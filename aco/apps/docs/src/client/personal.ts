// 私有评论（只有自己看得到）在客户端的存放和高亮。
// 私有评论不在 Y.Doc 里，正文里没有 comment mark：用装饰按「块 id + 引用原文」画出高亮，
// 高亮和普通评论一样带 data-comment，评论栏的定位、点击激活都能复用。

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { api, type CommentThread } from "./api.js";

type Listener = (list: CommentThread[]) => void;
const stores = new Map<string, { list: CommentThread[]; subs: Set<Listener> }>();

function store(docId: string) {
  let s = stores.get(docId);
  if (!s) stores.set(docId, (s = { list: [], subs: new Set() }));
  return s;
}

export function privateThreads(docId: string) {
  return store(docId).list;
}

export async function refreshPrivate(docId: string) {
  const s = store(docId);
  try {
    s.list = await api.listPrivateComments(docId);
  } catch {
    return s.list;
  }
  for (const fn of s.subs) fn(s.list);
  return s.list;
}

export function subscribePrivate(docId: string, fn: Listener) {
  const s = store(docId);
  s.subs.add(fn);
  return () => void s.subs.delete(fn);
}

export const isPrivate = (threadId: string) => threadId.startsWith("p-");

// 私有评论不往协同正文写标记。优先核对原偏移，移位后只定位唯一的引用。
export function quoteRange(doc: PMNode, blockId: string, quote: string | null, offset?: number) {
  let hit: { node: PMNode; pos: number } | null = null;
  doc.descendants((node, pos) => {
    if (hit) return false;
    if (node.attrs?.["block-id"] === blockId) {
      hit = { node, pos };
      return false;
    }
    return true;
  });
  if (!hit) return null;
  const { node, pos } = hit as { node: PMNode; pos: number };
  const text = node.textContent;
  if (!quote) return null;
  const placed = offset != null && text.startsWith(quote, offset);
  const rel = placed ? offset : text.indexOf(quote);
  if (rel < 0 || (!placed && rel !== text.lastIndexOf(quote))) return null;
  let acc = 0;
  let from: number | null = null;
  let to: number | null = null;
  node.descendants((n, p) => {
    if (!n.isText) return true;
    const abs = pos + 1 + p;
    const start = acc;
    acc += n.text!.length;
    if (from === null && rel < acc) from = abs + (rel - start);
    if (to === null && rel + quote!.length <= acc) to = abs + (rel + quote!.length - start);
    return true;
  });
  return from !== null && to !== null && to > from ? { from, to } : null;
}

const key = new PluginKey<DecorationSet>("privateComments");

function build(doc: PMNode, list: CommentThread[]) {
  const decos: Decoration[] = [];
  for (const t of list) {
    if (t.resolved) continue;
    const r = quoteRange(doc, t.blockId, t.quote, t.quoteOffset);
    if (r) decos.push(Decoration.inline(r.from, r.to, { "data-comment": t.id, class: "comment-private" }));
  }
  return DecorationSet.create(doc, decos);
}

export const PrivateComments = Extension.create<{ docId: string }>({
  name: "privateComments",
  addOptions() {
    return { docId: "" };
  },
  addProseMirrorPlugins() {
    const docId = this.options.docId;
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => build(state.doc, privateThreads(docId)),
          apply: (tr, old, _prev, state) =>
            tr.getMeta(key) ? build(state.doc, privateThreads(docId)) : tr.docChanged ? build(tr.doc, privateThreads(docId)) : old,
        },
        props: { decorations: (state) => key.getState(state) },
        view: (view) => {
          const un = subscribePrivate(docId, () => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(key, true));
          });
          refreshPrivate(docId);
          return { destroy: un };
        },
      }),
    ];
  },
});
