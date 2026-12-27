import { ui } from "./i18n.js";
// 修订模式（飞书「使用文档的修订模式」）：打开后自己的修改不直接生效，而是变成修订建议——
//   · 新写的字带 suggestInsert（绿色下划线），删掉的字不真删、带 suggestDelete（红色删除线）；
//   · 跨段落删除：删掉的整段结构原样插回，文字标删除、整块（图片、小组件、段落）标块级删除；
//   · 回车新起的段落 / 列表项、新插入的图片和小组件：块属性 suggest.kind = "ins"；
//   · 加粗、颜色、链接等格式：格式立即显示，同时记一个 suggestFormat（拒绝时按记录还原）。
// 协作者逐条或全部「接受 / 拒绝」。修订都是正文里的 mark / 块属性，经 Yjs 实时同步给所有人。

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, Selection, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { ReplaceStep, AddMarkStep, RemoveMarkStep, Mapping } from "@tiptap/pm/transform";
import { Fragment, Slice, type Node as PMNode, type Mark, type MarkType, type Schema } from "@tiptap/pm/model";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const suggestKey = new PluginKey("suggestMode");
const decoKey = new PluginKey<DecorationSet>("suggestBlocks");
const Y_SYNC = "y-sync$";
const SUGGEST_MARKS = new Set(["suggestInsert", "suggestDelete", "suggestFormat", "comment"]);

export interface SuggestUser {
  id: string;
  name: string;
}

export interface Suggestion {
  id: string;
  by: string;
  byId: string | null;
  at: string | null;
  inserted: string;
  deleted: string;
  formats: string[];
  blocks: { kind: "ins" | "del"; type: string }[];
  from: number;
}

type Attrs = { id: string; byId: string; by: string; at: string };

const newId = () => `s-${Math.random().toString(36).slice(2, 10)}`;

export const MARK_NAMES: Record<string, string> = {
  bold: ui("加粗"),
  italic: ui("斜体"),
  strike: ui("删除线"),
  underline: ui("下划线"),
  code: ui("行内代码"),
  link: ui("链接"),
  highlight: ui("背景色"),
  textStyle: ui("字体颜色"),
};
export const BLOCK_NAMES: Record<string, string> = {
  paragraph: ui("段落"),
  heading: ui("标题"),
  listItem: ui("列表项"),
  taskItem: ui("待办"),
  image: ui("图片"),
  horizontalRule: ui("分割线"),
  codeBlock: ui("代码块"),
  table: ui("表格"),
  blockquote: ui("引用"),
  callout: ui("高亮块"),
  fileBlock: ui("附件"),
  mathBlock: ui("公式"),
  boardBlock: ui("画板"),
  embedBlock: ui("网页"),
};

function suggestMarkOf(node: PMNode | null | undefined) {
  return node?.marks.find((m) => m.type.name === "suggestInsert" || m.type.name === "suggestDelete") ?? null;
}

const canSuggestBlock = (node: PMNode) => !!node.type.spec.attrs && "suggest" in (node.type.spec.attrs as object);

// 相邻位置已有自己的修订就沿用它的 id 和时间，连续输入、先删后写、回车接着写都算同一条建议。
function groupAttrs(doc: PMNode, before: number, after: number, me: SuggestUser, now: string): Attrs {
  const clamp = (p: number) => doc.resolve(Math.max(0, Math.min(p, doc.content.size)));
  const $b = clamp(before);
  const near: (PMNode | null | undefined)[] = [$b.nodeBefore, clamp(after).nodeAfter];
  // 段首：看上一段的末尾（回车后继续输入）
  if (!$b.nodeBefore && $b.parent.isTextblock) {
    const prev = Selection.findFrom(doc.resolve($b.before()), -1, true);
    if (prev) near.push(prev.$from.nodeBefore);
  }
  for (const n of near) {
    const m = suggestMarkOf(n);
    if (m && m.attrs.byId === me.id && m.attrs.id) return { id: m.attrs.id, byId: me.id, by: me.name, at: m.attrs.at ?? now };
  }
  // 在自己刚新增的块里写字：和这个块算同一条建议（回车新起一段再输入）
  for (let d = $b.depth; d > 0; d--) {
    const s = $b.node(d).attrs?.suggest;
    if (s?.kind === "ins" && s.byId === me.id && s.id) return { id: s.id, byId: me.id, by: me.name, at: s.at ?? now };
  }
  return { id: newId(), byId: me.id, by: me.name, at: now };
}

function isLocal(tr: Transaction) {
  return tr.docChanged && !tr.getMeta(Y_SYNC) && !tr.getMeta(suggestKey);
}

// 删除的内容插回去时：文字加删除线，能带块属性的整块标「块级删除」，自己提的插入建议直接丢掉。
function markDeleted(frag: Fragment, schema: Schema, attrs: Attrs, me: SuggestUser, topLevel: boolean): Fragment {
  const ins = schema.marks.suggestInsert;
  const del = schema.marks.suggestDelete;
  const out: PMNode[] = [];
  frag.forEach((n) => {
    if (n.isText) {
      const mine = n.marks.find((m) => m.type === ins && m.attrs.byId === me.id);
      if (mine && topLevel) return; // 同一段里删自己刚写的建议：真删
      const marks = n.marks.filter((m) => m.type !== ins || m.attrs.byId !== me.id);
      out.push(marks.some((m) => m.type === del) ? n.mark(marks) : n.mark(del.create(attrs).addToSet(marks)));
      return;
    }
    let node = n;
    if (!n.isInline && canSuggestBlock(n) && !n.attrs.suggest) {
      node = n.type.create({ ...n.attrs, suggest: { kind: "del", ...attrs } }, n.content, n.marks);
    }
    out.push(node.content.size ? node.copy(markDeleted(node.content, schema, attrs, me, false)) : node);
  });
  return Fragment.fromArray(out);
}

function track(trs: readonly Transaction[], oldState: EditorState, newState: EditorState, me: SuggestUser) {
  const schema = newState.schema;
  const insType = schema.marks.suggestInsert;
  const delType = schema.marks.suggestDelete;
  const fmtType = schema.marks.suggestFormat;
  if (!insType || !delType || !fmtType) return null;
  const all = new Mapping();
  const steps: { step: any; before: PMNode }[] = [];
  for (const tr of trs) {
    tr.steps.forEach((s, i) => {
      steps.push({ step: s, before: tr.docs[i] });
      all.appendMap(s.getMap());
    });
  }
  const inserts: { from: number; to: number }[] = [];
  const deletes: { at: number; slice: Slice; inline: boolean; to: number }[] = [];
  const formats: { from: number; to: number; op: "add" | "remove"; mark: Mark }[] = [];
  steps.forEach(({ step, before }, idx) => {
    const rest = all.slice(idx + 1);
    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      const s = step as unknown as { from: number; to: number; mark: Mark };
      if (SUGGEST_MARKS.has(s.mark.type.name)) return;
      const a = rest.map(s.from, 1);
      const b = rest.map(s.to, -1);
      if (b > a) formats.push({ from: a, to: b, op: step instanceof AddMarkStep ? "add" : "remove", mark: s.mark });
      return;
    }
    if (!(step instanceof ReplaceStep)) return; // 改块类型、缩进等结构调整直接生效
    const { from, to } = step as unknown as { from: number; to: number };
    if (step.slice.size > 0) {
      const a = rest.map(from, -1);
      const b = rest.map(from + step.slice.size, 1);
      if (b > a) inserts.push({ from: a, to: b });
    }
    if (to > from) {
      const $a = before.resolve(from);
      const $b = before.resolve(to);
      const inline = $a.sameParent($b) && $a.parent.isTextblock;
      deletes.push({ at: rest.map(from, -1), slice: before.slice(from, to), inline, to });
    }
  });
  if (!inserts.length && !deletes.length && !formats.length) return null;

  const out = newState.tr;
  const now = new Date().toISOString();
  // 1. 插入：文字标插入，新起的块（回车新段落、插入的图片/小组件）标块级插入
  for (const r of inserts) {
    const attrs = groupAttrs(out.doc, r.from, r.to, me, now);
    out.removeMark(r.from, r.to, delType);
    out.removeMark(r.from, r.to, insType);
    out.addMark(r.from, r.to, insType.create(attrs));
    out.doc.nodesBetween(r.from, r.to, (node, pos) => {
      if (pos >= r.from && pos < r.to && node.isBlock && canSuggestBlock(node) && !node.attrs.suggest) {
        out.setNodeMarkup(pos, undefined, { ...node.attrs, suggest: { kind: "ins", ...attrs } });
      }
      return true;
    });
  }
  // 2. 格式：记下加 / 去了哪个 mark
  for (const f of formats) {
    const attrs = groupAttrs(out.doc, f.from, f.to, me, now);
    out.addMark(f.from, f.to, fmtType.create({ ...attrs, op: f.op, mark: f.mark.toJSON() }));
  }
  // 3. 删除：从后往前原样插回
  deletes.sort((x, y) => y.at - x.at);
  let cursor: number | null = null;
  const oldSel = oldState.selection;
  const pureDelete = inserts.length === 0 && deletes.length === 1;
  for (const d of deletes) {
    const at = out.mapping.map(d.at, -1);
    const attrs = groupAttrs(out.doc, at, at, me, now);
    const frag = markDeleted(d.slice.content, schema, attrs, me, d.inline);
    if (!frag.size) continue;
    const before = out.doc.content.size;
    out.replace(at, at, new Slice(frag, d.slice.openStart, d.slice.openEnd));
    const size = out.doc.content.size - before;
    if (pureDelete) {
      // 退格：光标停在删除内容前面；向前删除（Delete 键）：停在后面
      const backspace = oldSel.empty ? oldSel.head === d.to : true;
      cursor = backspace ? at : at + size;
    }
  }
  if (cursor !== null) {
    try {
      out.setSelection(TextSelection.near(out.doc.resolve(Math.min(cursor, out.doc.content.size))));
    } catch {}
  }
  out.setMeta(suggestKey, true);
  out.setMeta("addToHistory", true);
  return out;
}

export const SuggestMode = Extension.create<{ user: SuggestUser }, { on: boolean }>({
  name: "suggestMode",
  addOptions() {
    return { user: { id: "", name: "" } };
  },
  addStorage() {
    return { on: false };
  },
  addProseMirrorPlugins() {
    const ext = this;
    return [
      new Plugin({
        key: suggestKey,
        appendTransaction(trs, oldState, newState) {
          if (!ext.storage.on) return null;
          const changed = trs.filter((t) => t.docChanged);
          if (!changed.length || !changed.every(isLocal)) return null;
          try {
            return track(changed, oldState, newState, ext.options.user);
          } catch (e) {
            console.warn("[docs] suggest tracking failed", e);
            return null;
          }
        },
      }),
      // 块级修订的样式（节点视图拿不到块属性，用装饰加类名）
      new Plugin<DecorationSet>({
        key: decoKey,
        state: {
          init: (_, state) => blockDecos(state.doc),
          apply: (tr, old) => (tr.docChanged ? blockDecos(tr.doc) : old),
        },
        props: { decorations: (state) => decoKey.getState(state) },
      }),
    ];
  },
});

function blockDecos(doc: PMNode) {
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    const s = node.attrs?.suggest;
    if (s?.kind && node.isBlock) {
      decos.push(Decoration.node(pos, pos + node.nodeSize, { class: `suggest-block suggest-block-${s.kind}`, "data-suggest": s.id ?? "" }));
    }
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, decos);
}

// ---- 读取 / 接受 / 拒绝 ----

export function listSuggestions(doc: PMNode): Suggestion[] {
  const map = new Map<string, Suggestion>();
  const get = (a: any, pos: number) => {
    const id = a.id ?? "?";
    let s = map.get(id);
    if (!s) map.set(id, (s = { id, by: a.by || ui("协作者"), byId: a.byId, at: a.at, inserted: "", deleted: "", formats: [], blocks: [], from: pos }));
    s.from = Math.min(s.from, pos);
    return s;
  };
  // 有文字的段落由文字本身说明；只有块、没有文字变化的建议最后补上块的说明，避免面板里出现空条目
  const textBlocks = new Map<string, Suggestion["blocks"]>();
  doc.descendants((n, pos) => {
    if (n.attrs?.suggest?.kind && n.isBlock) {
      const s = get(n.attrs.suggest, pos);
      const entry = { kind: n.attrs.suggest.kind as "ins" | "del", type: n.type.name };
      if (!n.isTextblock || !n.content.size) s.blocks.push(entry);
      else textBlocks.set(s.id, [...(textBlocks.get(s.id) ?? []), entry]);
    }
    if (!n.isText) return true;
    for (const m of n.marks) {
      if (m.type.name === "suggestInsert") get(m.attrs, pos).inserted += n.text;
      else if (m.type.name === "suggestDelete") get(m.attrs, pos).deleted += n.text;
      else if (m.type.name === "suggestFormat") {
        const s = get(m.attrs, pos);
        const name = `${m.attrs.op === "remove" ? ui("取消") : ""}${MARK_NAMES[m.attrs.mark?.type] ?? m.attrs.mark?.type ?? ui("格式")}`;
        if (!s.formats.includes(name)) s.formats.push(name);
      }
    }
    return false;
  });
  for (const s of map.values()) {
    if (!s.inserted && !s.deleted && !s.formats.length && !s.blocks.length) s.blocks.push(...(textBlocks.get(s.id) ?? []));
  }
  return [...map.values()].sort((a, b) => a.from - b.from);
}

type Range = [number, number];

function mergeRanges(list: Range[]): Range[] {
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const out: Range[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([...r] as Range);
  }
  return out;
}


// accept=true：插入的留下、删除的真删、格式保留；accept=false 反过来。ids 为空表示全部。
export function settleSuggestions(state: EditorState, dispatch: (tr: Transaction) => void, accept: boolean, ids?: string[]) {
  const { schema, doc } = state;
  const ins = schema.marks.suggestInsert;
  const del = schema.marks.suggestDelete;
  const fmt = schema.marks.suggestFormat;
  const want = (a: any) => !!a && (!ids || ids.includes(a.id));
  const tr = state.tr;
  // 每条建议要删掉的文字范围（同一条跨了多段时整体删除，段落随之合并）
  const removeText = new Map<string, Range[]>();
  const unmark: [number, number, Mark][] = [];
  const revert: [number, number, any][] = [];
  const blockClear: number[] = [];
  const blockDelete: [number, PMNode][] = [];
  const blockUnsplit: number[] = [];
  doc.descendants((n, pos) => {
    const s = n.attrs?.suggest;
    if (s && n.isBlock && want(s)) {
      const drop = accept ? s.kind === "del" : s.kind === "ins";
      if (!drop) blockClear.push(pos);
      else if (!n.isTextblock && n.isAtom) blockDelete.push([pos, n]);
      else if (s.kind === "ins") blockUnsplit.push(pos); // 回车新起的块：拒绝时并回上一块
      else blockDelete.push([pos, n]); // 删除建议里的整段：接受时内容删完再去掉空块
    }
    if (!n.isText) return true;
    for (const m of n.marks) {
      if (!want(m.attrs)) continue;
      if (m.type === fmt) {
        unmark.push([pos, pos + n.nodeSize, m]);
        if (!accept) revert.push([pos, pos + n.nodeSize, m.attrs]);
        continue;
      }
      if (m.type !== ins && m.type !== del) continue;
      const remove = accept ? m.type === del : m.type === ins;
      if (remove) {
        const list = removeText.get(m.attrs.id) ?? [];
        list.push([pos, pos + n.nodeSize]);
        removeText.set(m.attrs.id, list);
      } else unmark.push([pos, pos + n.nodeSize, m]);
    }
    return false;
  });
  // 不动位置的修改先做
  for (const [a, b, m] of unmark) tr.removeMark(a, b, m);
  for (const [a, b, attrs] of revert) {
    try {
      const mark = schema.markFromJSON(attrs.mark);
      if (attrs.op === "add") tr.removeMark(a, b, mark.type === schema.marks.textStyle || mark.type === schema.marks.highlight ? mark.type : mark);
      else tr.addMark(a, b, mark);
    } catch {}
  }
  for (const pos of blockClear) {
    const n = tr.doc.nodeAt(pos);
    if (n) tr.setNodeMarkup(pos, undefined, { ...n.attrs, suggest: null });
  }
  // 再按位置从后往前删
  const ranges: Range[] = [];
  for (const list of removeText.values()) {
    const min = Math.min(...list.map((r) => r[0]));
    const max = Math.max(...list.map((r) => r[1]));
    const spans = doc.resolve(min).parent !== doc.resolve(max).parent;
    if (spans) ranges.push([min, max]);
    else ranges.push(...list);
  }
  for (const [pos, n] of blockDelete) if (n.isAtom) ranges.push([pos, pos + n.nodeSize]);
  for (const [a, b] of mergeRanges(ranges).reverse()) tr.delete(tr.mapping.map(a), tr.mapping.map(b));
  // 拒绝回车新起的块：把它并回前一块
  for (const pos of [...blockUnsplit].sort((a, b) => b - a)) {
    const mapped = tr.mapping.mapResult(pos, 1);
    if (mapped.deleted) continue; // 已经随文字一起并掉了
    const p = mapped.pos;
    if (p <= 0 || p >= tr.doc.content.size) continue;
    const prev = Selection.findFrom(tr.doc.resolve(p), -1, true);
    const next = Selection.findFrom(tr.doc.resolve(p), 1, true);
    if (prev && next && prev.from < p && next.from > p) {
      try {
        tr.delete(prev.from, next.from);
      } catch {}
    }
  }
  // 删除建议里被删空的段落去掉
  for (const [pos, n] of [...blockDelete].sort((a, b) => b[0] - a[0])) {
    if (n.isAtom) continue;
    const mapped = tr.mapping.mapResult(pos, 1);
    if (mapped.deleted) continue;
    const p = mapped.pos;
    const cur = tr.doc.nodeAt(p);
    if (cur && cur.type === n.type && !cur.textContent && tr.doc.childCount > 1) {
      try {
        tr.delete(p, p + cur.nodeSize);
      } catch {}
    }
  }
  if (!tr.docChanged) return false;
  tr.setMeta(suggestKey, true);
  dispatch(tr);
  return true;
}
