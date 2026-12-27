import { ui } from "./i18n.js";
// 客户端编辑器插件：查找替换、标题折叠、飞书快捷键、Markdown 粘贴。

import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node as PMNode } from "@tiptap/pm/model";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import type { Doc as YDoc, Transaction as YTransaction } from "yjs";

import { findText } from "../shared/blocks.js";
import { isoToday, listTasks, taskInfo, taskSlots } from "../shared/tasks.js";
import { markdownToJson } from "../shared/markdown.js";
import { pref } from "./prefs.js";
import { toast } from "./ui.js";

// 连续输入由 Yjs 合并。显式点击的确认、替换或勾选各占一次撤销。
export function dispatchSeparately(view: EditorView, tr: Transaction) {
  const undo = yUndoPluginKey.getState(view.state)?.undoManager;
  undo?.stopCapturing();
  view.dispatch(tr);
  undo?.stopCapturing();
}

// 把结果附在这次正文同步自己的事务中。撤销 / 重做覆盖正文与结果，但不回滚任何人的讨论。
export function dispatchReview(view: EditorView, tr: Transaction, ids: string[], accept: boolean) {
  const doc: YDoc | undefined = ySyncPluginKey.getState(view.state)?.doc;
  if (!doc) return dispatchSeparately(view, tr);
  const results = doc.getMap<boolean>("reviewResults");
  yUndoPluginKey.getState(view.state)?.undoManager?.addToScope(results);
  const record = (transaction: YTransaction) => {
    if (transaction.origin !== ySyncPluginKey) return;
    doc.off("beforeTransaction", record);
    for (const id of ids) results.set(id, accept);
  };
  doc.on("beforeTransaction", record);
  try {
    dispatchSeparately(view, tr);
  } finally {
    doc.off("beforeTransaction", record);
  }
}

// ---------- 查找替换 ----------

export interface FindState {
  open: boolean;
  selection: { from: number; to: number } | null;
  onlySelection: boolean;
  query: string;
  caseSensitive: boolean;
  matches: { from: number; to: number }[];
  index: number;
}

export const findKey = new PluginKey<FindState>("findReplace");

export const FindReplace = Extension.create({
  name: "findReplace",

  addProseMirrorPlugins() {
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ open: false, selection: null, onlySelection: false, query: "", caseSensitive: false, matches: [], index: 0 }),
          apply(tr, prev) {
            const meta = tr.getMeta(findKey) as Partial<FindState> | undefined;
            if (!meta && !tr.docChanged) return prev;
            const next = { ...prev, ...(meta ?? {}) };
            if (!next.open && !meta) return prev;
            if (tr.docChanged && prev.selection) {
              // Yjs 同步可能把一整段视为替换。不能让原来的几个字变成整段的替换范围。
              const remote = !!tr.getMeta(ySyncPluginKey);
              const { from, to } = prev.selection;
              const start = tr.mapping.mapResult(from, remote ? 1 : -1);
              const end = tr.mapping.mapResult(to, remote ? -1 : 1);
              const lost = start.pos >= end.pos || (remote && (start.deleted || end.deleted ||
                !tr.before.slice(from, to).eq(tr.doc.slice(start.pos, end.pos))));
              next.selection = lost ? null : { from: start.pos, to: end.pos };
            }
            if (meta?.query !== undefined || meta?.caseSensitive !== undefined ||
                meta?.onlySelection !== undefined || tr.docChanged) {
              next.matches = next.onlySelection && !next.selection
                ? [] : findText(tr.doc, next.query, next.caseSensitive, next.onlySelection ? next.selection : null);
              if (next.index >= next.matches.length) next.index = Math.max(0, next.matches.length - 1);
            }
            return next;
          },
        },
        props: {
          decorations(state) {
            const s = findKey.getState(state);
            if (!s?.query || !s.matches.length) return null;
            return DecorationSet.create(
              state.doc,
              s.matches.map((m, i) =>
                Decoration.inline(m.from, m.to, { class: i === s.index ? "find-hit current" : "find-hit" }),
              ),
            );
          },
        },
      }),
    ];
  },
});

export function findState(state: EditorState) {
  return findKey.getState(state)!;
}

export function setFind(view: { state: EditorState; dispatch: (tr: Transaction) => void }, patch: Partial<FindState>) {
  view.dispatch(view.state.tr.setMeta(findKey, patch));
}

// ---------- 标题折叠（只影响本机显示，不改文档）----------

export const foldKey = new PluginKey<{ folded: Set<string> }>("headingFold");

export function toggleHeading(view: EditorView, id: string) {
  view.dispatch(view.state.tr.setMeta(foldKey, id));
}

// 目录、锚点、任务和评论共用。只展开目标上方仍然包围它的章节，同级和其他分支维持原状。
export function revealPosition(view: EditorView, position: number) {
  const { state } = view;
  const folded = foldKey.getState(state)?.folded;
  if (!folded?.size) return;
  const ancestors: { level: number; id: string }[] = [];
  state.doc.forEach((node, pos) => {
    if (pos > position || node.type.name !== "heading") return;
    const { level } = node.attrs;
    while (ancestors.length && ancestors[ancestors.length - 1].level >= level) ancestors.pop();
    const id = node.attrs["block-id"];
    if (pos + node.nodeSize <= position && folded.has(id)) ancestors.push({ level, id });
  });
  if (ancestors.length) {
    view.dispatch(state.tr.setMeta(foldKey, { expand: ancestors.map((a) => a.id) }));
  }
}

export function revealElement(view: EditorView, selector: string) {
  const element = view.dom.querySelector(selector);
  if (!element || !element.closest(".fold-hidden")) return element;
  revealPosition(view, view.posAtDOM(element, 0));
  return view.dom.querySelector(selector);
}

export function revealBlock(view: EditorView, blockId: string) {
  return revealElement(view, `[data-block-id="${CSS.escape(blockId)}"]`);
}

// 不给 ProseMirror 管理的节点改 class，避免触发 DOM 重读或让高亮被下一次绘制抹掉。
export function showAnchor(element: Element, flash = true, block: ScrollLogicalPosition = "center") {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({ block, behavior: reduce ? "instant" : "smooth" });
  if (flash) element.animate?.([
    { backgroundColor: "rgba(51,112,255,.15)", offset: 0 },
    { backgroundColor: "rgba(51,112,255,.15)", offset: 0.6 },
    { backgroundColor: "transparent" },
  ], { duration: reduce ? 0 : 1600 });
}

function foldStorageKey(docId: string) {
  return `docs-fold:${docId}`;
}

export function createHeadingFold(docId: string) {
  let initial = new Set<string>();
  try {
    initial = new Set(JSON.parse(localStorage.getItem(foldStorageKey(docId)) ?? "[]"));
  } catch {}
  return Extension.create({
    name: "headingFold",
    addProseMirrorPlugins() {
      return [
        new Plugin<{ folded: Set<string> }>({
          key: foldKey,
          state: {
            init: () => ({ folded: initial }),
            apply(tr, prev) {
              const toggle = tr.getMeta(foldKey) as string | { expand: string[] } | undefined;
              if (!toggle) return prev;
              const folded = new Set(prev.folded);
              if (typeof toggle === "object") toggle.expand.forEach((id) => folded.delete(id));
              else if (folded.has(toggle)) folded.delete(toggle);
              else folded.add(toggle);
              try {
                localStorage.setItem(foldStorageKey(docId), JSON.stringify([...folded]));
              } catch {}
              return { folded };
            },
          },
          props: {
            decorations(state) {
              if (findKey.getState(state)?.open) return null;
              const { folded } = foldKey.getState(state)!;
              const decos: Decoration[] = [];
              let hideBelow = 0; // 正在折叠的标题级别；0 = 没有
              state.doc.forEach((node, pos) => {
                const isHeading = node.type.name === "heading";
                const level = isHeading ? (node.attrs.level as number) : 99;
                if (hideBelow && level <= hideBelow) hideBelow = 0;
                if (hideBelow) {
                  decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "fold-hidden" }));
                  return;
                }
                if (isHeading) {
                  const id = node.attrs["block-id"] as string;
                  const isFolded = !!id && folded.has(id);
                  decos.push(
                    Decoration.widget(
                      pos + 1,
                      (view) => {
                        const el = document.createElement("button");
                        el.type = "button";
                        el.className = `fold-toggle ${isFolded ? "folded" : ""}`;
                        el.contentEditable = "false";
                        el.dataset.foldId = id;
                        el.title = isFolded ? ui("展开") : ui("折叠");
                        el.setAttribute("aria-label", ui("{0}章节", el.title));
                        el.setAttribute("aria-expanded", String(!isFolded));
                        // 标题手柄可能在按下和松开之间完成定位，点击应仍交给按下的箭头。
                        el.addEventListener("pointerdown", (e) => {
                          if (e.isPrimary && e.button === 0) el.setPointerCapture(e.pointerId);
                        });
                        el.addEventListener("mousedown", (e) => e.preventDefault());
                        el.addEventListener("click", (e) => {
                          if (!id || view.isDestroyed) return;
                          e.preventDefault();
                          const focused = document.activeElement === el;
                          toggleHeading(view, id);
                          if (focused) view.dom.querySelector<HTMLElement>(`[data-fold-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
                        });
                        el.innerHTML =
                          '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M2 3.2 5 6.6 8 3.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
                        return el;
                      },
                      { side: -1, key: `fold-${id}-${isFolded}`, ignoreSelection: true, stopEvent: () => true },
                    ),
                  );
                  if (isFolded) {
                    decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "is-folded" }));
                    hideBelow = level;
                  }
                }
              });
              return DecorationSet.create(state.doc, decos);
            },
          },
        }),
      ];
    },
  });
}

// ---------- 飞书快捷键 ----------

export const FeishuKeys = Extension.create({
  name: "feishuKeys",
  addKeyboardShortcuts() {
    const e = this.editor;
    return {
      "Mod-Shift-x": () => e.commands.toggleStrike(),
      "Mod-Shift-h": () => e.commands.toggleHighlight({ color: "#ffffcc" }),
      "Mod-Alt-0": () => e.commands.setParagraph(),
      "Mod-Alt-7": () => e.commands.toggleOrderedList(),
      "Mod-Alt-8": () => e.commands.toggleBulletList(),
      "Mod-Alt-9": () => e.commands.toggleTaskList(),
      "Mod-Alt-c": () => e.commands.toggleCodeBlock(),
      "Mod-k": () => {
        window.dispatchEvent(new CustomEvent("pac-docs-link"));
        return true;
      },
      "Mod-Alt-m": () => {
        if (e.state.selection.empty) return false;
        window.dispatchEvent(new CustomEvent("pac-docs-comment"));
        return true;
      },
    };
  },
});

// ---------- 粘贴 Markdown 自动转格式 ----------

const MD_HINT = /(^|\n)(#{1,6} |\s*[-*+] |\s*\d+\. |> |```|\|.+\||- \[[ xX]\] |:::callout|\$\$)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/;

export const MarkdownPaste = Extension.create({
  name: "markdownPaste",
  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey("markdownPaste"),
        props: {
          handlePaste(view, event) {
            const data = event.clipboardData;
            if (!data) return false;
            if (data.types.includes("text/html") || data.files.length) return false;
            const text = data.getData("text/plain");
            if (!text || !MD_HINT.test(text)) return false;
            const { $from } = view.state.selection;
            if ($from.parent.type.name === "codeBlock") return false;
            try {
              const json = markdownToJson(text);
              const content = json.content ?? [];
              if (!content.length) return false;
              // 单段落：只插行内内容，不打断当前段落
              if (content.length === 1 && content[0].type === "paragraph") {
                editor.chain().focus().insertContent(content[0].content ?? []).run();
              } else {
                editor.chain().focus().insertContent(content).run();
              }
              return true;
            } catch {
              return false;
            }
          },
        },
      }),
    ];
  },
});

// 光标移到某个位置并滚动到可见
export function focusAt(view: { state: EditorState; dispatch: (tr: Transaction) => void; focus: () => void }, pos: number) {
  const tr = view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(pos)));
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

// ---------- 章节标题自动编号（飞书「设置文档章节标题与目录」）----------
// 只算编号、写到标题的 data-num 上；是否显示由页面上的 .heading-numbers 类决定，目录用同一个函数。

export function headingNumbers(levels: number[]): string[] {
  if (!levels.length) return [];
  const base = Math.min(...levels);
  const counters: number[] = [];
  return levels.map((level) => {
    const depth = level - base;
    counters.length = depth + 1;
    for (let i = 0; i < depth; i++) counters[i] = counters[i] || 1;
    counters[depth] = (counters[depth] || 0) + 1;
    return depth === 0 ? `${counters[0]}.` : counters.join(".");
  });
}

const numberKey = new PluginKey<DecorationSet>("headingNumbers");

function numberDecorations(doc: PMNode) {
  const heads: { pos: number; node: PMNode }[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name === "heading") heads.push({ pos, node });
  });
  const nums = headingNumbers(heads.map((h) => h.node.attrs.level));
  return DecorationSet.create(
    doc,
    heads.map((h, i) => Decoration.node(h.pos, h.pos + h.node.nodeSize, { "data-num": nums[i] })),
  );
}

export const HeadingNumbers = Extension.create({
  name: "headingNumbers",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: numberKey,
        state: {
          init: (_, state) => numberDecorations(state.doc),
          apply: (tr, old) => (tr.docChanged ? numberDecorations(tr.doc) : old),
        },
        props: {
          decorations: (state) => numberKey.getState(state),
        },
      }),
    ];
  },
});

// ---------- 任务的负责人与截止日期（飞书「在文档中创建任务」）----------
// 负责人、截止日期就是任务行末的 @人 和 @日期 胶囊，所以协同、markdown、导出都不用另外处理；
// 这里只给任务行加一个「设置」入口，并按截止日期标出逾期 / 今天到期。

const taskKey = new PluginKey<ReturnType<typeof taskDecorations>>("taskMeta");

export { isoToday };

export function documentTasks(state: EditorState) {
  return taskKey.getState(state)?.tasks ?? [];
}

type People = () => { id: string; label: string }[];

function taskAt(view: EditorView, pos: number) {
  if (view.isDestroyed || pos < 0 || pos > view.state.doc.content.size) return null;
  const $pos = view.state.doc.resolve(pos);
  for (let d = $pos.depth - 1; d > 0; d--) {
    if ($pos.node(d).type.name === "taskItem") return { item: $pos.node(d), itemPos: $pos.before(d), para: $pos.node(d + 1), paraPos: $pos.before(d + 1) };
  }
  return null;
}

// 把任务第一段里原有的 @人 / @日期 换成新的。
export function setTaskMeta(view: EditorView, pos: number, owner: { id: string; label: string } | null, due: string | null) {
  const hit = taskAt(view, pos);
  if (!hit || !hit.para || !view.editable) return;
  const { schema } = view.state;
  const tr = view.state.tr;
  const slots = taskSlots(hit.item);
  const changes = [
    { offset: slots.owner, attrs: owner },
    { offset: slots.due, attrs: due ? { date: due } : null },
  ];
  for (const { offset, attrs } of changes.sort((a, b) => b.offset - a.offset)) {
    if (offset < 0) continue;
    const from = hit.paraPos + 1 + offset;
    if (attrs) tr.setNodeMarkup(from, undefined, attrs);
    else tr.delete(from, from + 1);
  }
  // 去掉行尾多余空格再追加胶囊
  const para = tr.doc.nodeAt(hit.paraPos)!;
  let end = hit.paraPos + para.nodeSize - 1;
  const last = para.lastChild;
  if (last?.isText && /\s+$/.test(last.text!)) {
    const n = last.text!.match(/\s+$/)![0].length;
    tr.delete(end - n, end);
    end -= n;
  }
  const nodes: PMNode[] = [];
  const space = () => schema.text(" ");
  if (owner && slots.owner < 0) nodes.push(space(), schema.nodes.userMention.create(owner));
  if (due && slots.due < 0) nodes.push(space(), schema.nodes.dateChip.create({ date: due }));
  if (end === hit.paraPos + 1 && nodes.length) nodes.shift(); // 空任务不要前导空格
  if (nodes.length) tr.insert(end, nodes);
  if (tr.docChanged) dispatchSeparately(view, tr);
}

let closeTaskPop: (() => void) | undefined;
export function openTaskPop(view: EditorView, anchor: HTMLElement, pos: number, people: People) {
  closeTaskPop?.();
  const hit = taskAt(view, pos);
  if (!hit || !view.editable) return;
  const info = taskInfo(hit.item);
  if (info.pending) {
    toast(ui("请先确认任务中的修订"));
    return;
  }
  const pop = document.createElement("div");
  pop.className = "task-meta-pop";
  pop.setAttribute("role", "dialog");
  pop.setAttribute("aria-label", ui("任务设置"));
  const list = people();
  if (info.owner && !list.some((p) => p.id === info.owner!.id)) list.unshift(info.owner);
  pop.innerHTML = `
    <div class="task-meta-title">任务设置</div>
    <label>负责人<select data-k="owner"><option value="">未指定</option></select></label>
    <label>截止日期<input type="date" data-k="due"></label>
    <div class="task-meta-quick"><button data-d="0">今天</button><button data-d="1">明天</button><button data-d="7">下周</button></div>
    <div class="task-meta-foot"><button class="btn small" data-act="clear">清除</button><button class="btn small primary" data-act="ok">确定</button></div>`;
  // Translate this static form before adding any visitor or collaborator names.
  const labels = document.createTreeWalker(pop, NodeFilter.SHOW_TEXT);
  while (labels.nextNode()) {
    const text = labels.currentNode;
    if (text.textContent?.trim()) text.textContent = ui(text.textContent);
  }
  const sel = pop.querySelector("select")!;
  for (const p of list) {
    const o = document.createElement("option");
    o.value = p.id;
    o.textContent = p.label;
    sel.appendChild(o);
  }
  sel.value = info.owner?.id ?? "";
  const date = pop.querySelector("input")!;
  date.value = info.due ?? "";
  const close = () => {
    if (!pop.isConnected) return;
    closeTaskPop = undefined;
    pop.remove();
    document.removeEventListener("mousedown", outside, true);
    document.removeEventListener("keydown", esc, true);
  };
  const outside = (e: MouseEvent) => {
    if (!pop.contains(e.target as Node)) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
      anchor.focus({ preventScroll: true });
    }
  };
  pop.addEventListener("click", (e) => {
    const b = (e.target as HTMLElement).closest("button");
    if (!b) return;
    e.preventDefault();
    if (b.dataset.d) {
      const d = new Date();
      d.setDate(d.getDate() + Number(b.dataset.d));
      date.value = isoToday(d);
      return;
    }
    if (!anchor.isConnected || !view.editable || taskAt(view, pos)?.item !== hit.item) {
      close();
      return toast(ui("任务已变化，请重新打开任务设置"));
    }
    if (b.dataset.act === "clear") setTaskMeta(view, pos, null, null);
    if (b.dataset.act === "ok") {
      const owner = list.find((p) => p.id === sel.value) ?? null;
      setTaskMeta(view, pos, owner, date.value || null);
    }
    close();
    if (anchor.closest(".tasks-panel")) anchor.focus({ preventScroll: true });
    else view.focus();
  });
  document.body.appendChild(pop);
  const r = anchor.getBoundingClientRect();
  const w = pop.offsetWidth;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left))}px`;
  const h = pop.offsetHeight;
  const below = r.bottom + 6;
  pop.style.top = `${Math.max(8, below + h + 8 <= window.innerHeight ? below : r.top - h - 6)}px`;
  closeTaskPop = close;
  document.addEventListener("mousedown", outside, true);
  document.addEventListener("keydown", esc, true);
  sel.focus({ preventScroll: true });
  return close;
}

function taskDecorations(doc: PMNode, people: People) {
  const decos: Decoration[] = [];
  const today = isoToday();
  const tasks = listTasks(doc);
  for (const { node, pos, task: info } of tasks) {
    const cls = info.done ? "" : info.due && info.due < today ? "task-overdue" : info.due === today ? "task-due-today" : "";
    if (cls) decos.push(Decoration.node(pos, pos + node.nodeSize, { class: cls }));
    const first = node.firstChild;
    if (first?.isTextblock) {
      const has = !!(info.due || info.owner);
      decos.push(
        Decoration.widget(
          pos + 1 + first.nodeSize - 1,
          (view, getPos) => {
            const b = document.createElement("button");
            b.className = `task-meta-btn${has ? " has" : ""}`;
            b.type = "button";
            b.contentEditable = "false";
            b.title = ui("设置负责人和截止日期");
            b.textContent = has ? "…" : ui("+ 负责人 / 截止日期");
            b.addEventListener("mousedown", (e) => e.preventDefault());
            b.addEventListener("click", (e) => {
              e.preventDefault();
              e.stopPropagation();
              const p = getPos();
              if (view.editable && p != null) openTaskPop(view, b, p, people);
            });
            return b;
          },
          { side: 1, key: `task-meta-${has}`, ignoreSelection: true },
        ),
      );
    }
  }
  return { tasks, decorations: DecorationSet.create(doc, decos) };
}

export const TaskMeta = Extension.create<{ getPeople: People }>({
  name: "taskMeta",
  addOptions() {
    return { getPeople: () => [] };
  },
  addProseMirrorPlugins() {
    const people = () => this.options.getPeople();
    return [
      new Plugin<ReturnType<typeof taskDecorations>>({
        key: taskKey,
        state: {
          init: (_, state) => taskDecorations(state.doc, people),
          apply: (tr, old) => (tr.docChanged ? taskDecorations(tr.doc, people) : old),
        },
        props: {
          decorations: (state) => taskKey.getState(state)?.decorations,
        },
        view: () => ({ destroy: () => closeTaskPop?.() }),
      }),
    ];
  },
});

// 句首：段落开头、英文句末标点加空格之后、中文句末标点之后
const SENTENCE_START = /(?:^|[.!?]["')\]]?\s+|[。！？]\s*)([a-z][a-z']*)$/;

/** 输入空格或标点结束一个英文单词时，若它在句首且全是小写，把首字母改成大写。代码里不改。 */
export function autoCapitalize(before: string): number | null {
  const m = before.match(SENTENCE_START);
  if (!m) return null;
  return before.length - m[1].length;
}

export const AutoCapitalize = Extension.create({
  name: "autoCapitalize",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("autoCapitalize"),
        props: {
          handleTextInput(view, from, to, text) {
            if (!/^[\s,;:.!?，。；：！？]$/.test(text) || from !== to || !pref("autocap")) return false;
            const { state } = view;
            const $from = state.doc.resolve(from);
            const parent = $from.parent;
            if (!parent.isTextblock || parent.type.spec.code) return false;
            if (state.schema.marks.code && $from.marks().some((m) => m.type === state.schema.marks.code)) return false;
            const before = parent.textBetween(0, $from.parentOffset, undefined, "￼");
            const at = autoCapitalize(before);
            if (at === null) return false;
            const pos = $from.start() + at;
            const ch = state.doc.textBetween(pos, pos + 1);
            const marks = state.doc.resolve(pos + 1).marks();
            const tr = state.tr.replaceWith(pos, pos + 1, state.schema.text(ch.toUpperCase(), marks)).insertText(text, from, to);
            view.dispatch(tr);
            return true;
          },
        },
      }),
    ];
  },
});
