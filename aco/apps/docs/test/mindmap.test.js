import { test } from "node:test";
import assert from "node:assert/strict";
import {
  change, child, countRight, createMindmapData, decodeBranch, duplicate, encodeBranch, fromOutline, getRoot, insert, label, locate,
  move, outline, remove, rename,
} from "../src/client/mindmap/model.ts";
import { schema } from "../src/shared/schema.js";
import { jsonToMarkdown, markdownToJson } from "../src/shared/markdown.js";

test("思维导图只接管能无损编辑的单棵主题树", () => {
  const data = createMindmapData();
  const root = getRoot(data);
  assert.equal(root, data.children[0]);
  assert.equal(getRoot({ ...data, theme: { themeColorMode: "default" } }), root);
  assert.equal(getRoot({ children: [root, { type: "draw" }] }), null);
  assert.equal(getRoot({ ...data, theme: { themeColorMode: "dark" } }), null);
  assert.equal(getRoot({ children: [{ ...root, layout: "fishbone" }] }), null);
  assert.equal(getRoot({ children: [{ ...root, pacTheme: "__proto__" }] }), null);
  assert.equal(getRoot({ children: [{ ...root, children: [...root.children, root.children[0]] }] }), null);
  const rich = structuredClone(data);
  rich.children[0].children[0].data.topic.children[0].bold = true;
  assert.equal(getRoot(rich), null);
  const custom = structuredClone(data);
  custom.children[0].children[1].strokeColor = "#ffaa88";
  assert.equal(getRoot(custom), null);
});

test("拖动时保留子树，不能把主题放入自身或后代", () => {
  const root = getRoot(createMindmapData());
  const snapshot = structuredClone(root);
  const [a, b] = root.children;
  assert.equal(move(root, a.id, a.id, "after"), root);
  assert.equal(move(root, a.id, a.children[0].id, "inside"), root);
  assert.equal(move(root, a.id, "missing", "before"), root);
  assert.equal(move(root, root.id, b.id, "inside"), root);
  assert.equal(remove(root, root.id), root);
  const nested = move(root, a.id, b.id, "inside");
  assert.equal(countRight(nested), 1);
  assert.equal(locate(nested, a.id).parent.id, b.id);
  assert.equal(locate(nested, a.children[0].id).depth, 3);
  const restored = move(nested, a.id, b.id, "before");
  assert.deepEqual(restored.children.map((item) => item.id), root.children.map((item) => item.id));
  assert.equal(countRight(restored), 2);
  assert.deepEqual(root, snapshot);
});

test("左右布局增删分支时旧图颜色保持稳定，新主题交替分到两边", () => {
  const root = getRoot(createMindmapData());
  for (const item of root.children) delete item.pacColor;
  const extra = child("新主题");
  const withRight = insert(root, root.id, [extra]);
  assert.equal(countRight(withRight), 3);
  assert.equal(withRight.children[2].id, extra.id);
  const withLeft = insert(withRight, root.id, [child("另一个主题")]);
  assert.equal(countRight(withLeft), 3);
  assert.deepEqual(withLeft.children.map((n) => n.pacColor), [0, 1, 4, 2, 3, 5]);
  const removed = remove(withLeft, root.children[0].id);
  assert.equal(countRight(removed), 2);
  assert.deepEqual(removed.children.map((n) => n.pacColor), [1, 4, 2, 3, 5]);
  assert.ok(root.children.every((item) => item.pacColor === undefined));
  const pasted = insert(root, root.id, fromOutline("A\nB\nC\nD\nE"));
  assert.equal(countRight(pasted), 5);
  assert.deepEqual(pasted.children.map(label), ["分支主题 1", "分支主题 2", "A", "B", "C", "分支主题 3", "分支主题 4", "D", "E"]);
});

test("粘贴缩进大纲、克隆和编辑不会改变原分支", () => {
  const [a, b] = fromOutline("1. 调研\r\n    - 访谈用户\r\n\t\t• 整理笔记\n  * 分析\n\n2. 发布");
  assert.equal(outline(a), "调研\n\t访谈用户\n\t\t整理笔记\n\t分析");
  assert.equal(label(b), "发布");
  const copy = duplicate(a);
  assert.equal(outline(copy), outline(a));
  assert.notEqual(copy.id, a.id);
  assert.notEqual(copy.children[0].children[0].id, a.children[0].children[0].id);
  const edited = change(copy, copy.children[0].id, (node) => rename(node, "改写"));
  assert.equal(label(edited.children[0]), "改写");
  assert.equal(label(a.children[0]), "访谈用户");
  assert.equal(change(copy, "不存在", () => a), copy);
});

test("导图之间粘贴保留配色、折叠和换行，拒绝格式错误或与纯文本不符的内容", () => {
  const original = { ...child("目标\\n第一季度", [child("一月")]), pacColor: 3, isCollapsed: true };
  const raw = encodeBranch(original);
  const copy = decodeBranch(raw, outline(original));
  assert.equal(label(copy), label(original));
  assert.equal(copy.pacColor, 3);
  assert.equal(copy.isCollapsed, true);
  assert.notEqual(copy.id, original.id);
  assert.notEqual(copy.children[0].id, original.children[0].id);
  assert.equal(decodeBranch(raw, "其他文字"), null);
  assert.equal(decodeBranch("{", "目标"), null);
  assert.equal(decodeBranch('{"text":"目标","children":[null]}', "目标"), null);
  assert.equal(decodeBranch('{"text":"目标","children":[],"color":-1,"id":"preserved"}', "目标").pacColor, undefined);
});

test("样式、折叠、多行文本及画板视口经过 schema 与 Markdown 往返后不变", () => {
  const data = createMindmapData();
  data.viewport = { zoom: 0.8, x: 80, y: 36 };
  const root = getRoot(data);
  Object.assign(root, { pacShape: "pill", pacTheme: "forest", branchShape: "polyline", layout: "downward" });
  root.children[0] = { ...rename(root.children[0], "产品计划 🗺️\nQ1 <test> & 迭代"), isCollapsed: true };
  const doc = schema().nodeFromJSON({
    type: "doc",
    content: [{ type: "boardBlock", attrs: { mode: "mindmap", data, height: 510 } }],
  });
  const round = markdownToJson(jsonToMarkdown(doc.toJSON())).content[0].attrs;
  assert.equal(round.mode, "mindmap");
  assert.equal(round.height, 510);
  assert.deepEqual(round.data, data);
  assert.deepEqual(getRoot(round.data), root);
});

import { Window } from "happy-dom";
import { annotate, asRoot, descendants, foldTo, matching, topicPath } from "@t3tools/pac-mindmap/model";
import { fromFreeMind, toFreeMind, toMarkdown } from "@t3tools/pac-mindmap/formats";

test("导图与大纲共用描述和完成状态，查找与折叠覆盖全部后代，复制保留节点资料", () => {
  const [item] = fromOutline("# 项目\n## 交付\n- [x] 设计\n  > 内测\n  - 核对深色\n## 推广");
  const tree = asRoot(item);
  const folded = foldTo(tree, 1);
  assert.equal(descendants(folded.children[0]), 2);
  assert.equal(folded.children[0].isCollapsed, true);
  const hit = matching(folded, "内测")[0];
  assert.equal(hit.pacNote.done, true);
  assert.deepEqual(matching(folded, "深色", true), []);
  assert.deepEqual(topicPath(folded, hit.id).map(label), ["项目", "交付", "设计"]);
  assert.equal(outline(fromOutline(toMarkdown(tree))[0]), outline(tree));
  assert.equal(foldTo(folded, Infinity).children[0].isCollapsed, false);
  const marked = annotate(hit, { bold: true, highlight: "#fedcba", icon: "🎯", italic: true, link: "https://example.org/plan" });
  const copy = decodeBranch(encodeBranch(marked), outline(marked));
  assert.deepEqual(copy.pacNote, marked.pacNote);
  assert.notEqual(copy.id, hit.id);
  assert.deepEqual(annotate(copy, { done: false, description: "" }).pacNote,
    { bold: true, highlight: "#fedcba", icon: "🎯", italic: true, link: "https://example.org/plan" });
  assert.equal(marked.pacNote.done, true);
});

test("FreeMind 往返保留多行、注释、样式和左右分支，不采用外部链接或导入的 id", async () => {
  const win = new Window();
  try {
    const parse = (s) => fromFreeMind(s, new win.DOMParser());
    const tree = getRoot(createMindmapData());
    Object.assign(tree, { pacTheme: "forest", branchShape: "polyline" });
    tree.children[1] = annotate(rename(tree.children[1], "上线 <检查>\nA & B"), {
      done: true, underline: true, italic: true, bold: true, color: "#824fea", size: 18, highlight: "#ffff00",
      description: "资料 & 内容\n第二行", link: "https://example.org/a?b=1&c=2",
      picture: { src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==", width: 100, height: 60 },
    });
    tree.children[1].isCollapsed = true;
    const xml = toFreeMind(tree);
    assert.ok(xml.includes('POSITION="left"'));
    assert.ok(xml.includes('TYPE="NOTE"'));
    assert.throws(() => parse(xml.replace(/data:image\/png;base64,[a-zA-Z0-9+/=]+/, "data:image/png;base64,aGVsbG8=")), /图片/);
    const restored = parse(xml);
    assert.equal(outline(restored), outline(tree));
    assert.notEqual(tree.children[1].id, restored.children[1].id);
    assert.deepEqual(restored.children[1].pacNote, tree.children[1].pacNote);
    assert.equal(restored.children[1].isCollapsed, true);
    assert.equal(restored.pacTheme, "forest");
    assert.equal(restored.branchShape, "polyline");
    assert.equal(restored.rightNodeCount, 2);
    const external = parse('<map version="1.0.1"><node TEXT="导入" ID="file"><node TEXT="左" POSITION="left" LINK="javascript:alert(1)"/><node POSITION="right"><richcontent TYPE="NODE"><html><body><p>右</p></body></html></richcontent></node></node></map>');
    assert.equal(external.layout, "standard");
    assert.deepEqual(external.children.map(label), ["右", "左"]);
    assert.notEqual(external.id, "file");
    assert.equal(external.children[1].pacNote, undefined);
    assert.throws(() => parse('<!DOCTYPE map><map><node TEXT="外部"/></map>'));
    assert.throws(() => parse('<map><node TEXT="一"/><node TEXT="二"/></map>'));
    assert.throws(() => parse('<map>' + '<node TEXT="层">'.repeat(82) + '</node>'.repeat(82) + '</map>'));
  } finally { await win.happyDOM.close(); }
});

import { exportMarkdown } from "../src/shared/markdown.js";
import { exportDocx } from "../src/server/importexport.js";
import mammoth from "mammoth";

test("可读 Markdown 创建思维笔记和导图，存储无损，便携版与 Word 导出带上子主题和描述", async () => {
  const md = '前言\n\n:::mindnote{layout="left" theme="ink"}\n# 试用反馈\n- [x] 采访\n  > 约访七位用户\n  - 制定提纲\n:::\n\n后记';
  const json = markdownToJson(md);
  const attrs = json.content[1].attrs;
  const root = getRoot(attrs.data);
  assert.equal(attrs.mode, "mindmap");
  assert.equal(root.pacView, "outline");
  assert.equal(root.layout, "left");
  assert.equal(root.pacTheme, "ink");
  assert.equal(root.children[0].pacNote.done, true);
  root.children[0].isCollapsed = true;
  assert.deepEqual(markdownToJson(jsonToMarkdown(json)).content[1].attrs.data, attrs.data);
  const portable = exportMarkdown(json);
  assert.match(portable, /# 试用反馈\n- \[x\] 采访\n  > 约访七位用户\n  - 制定提纲/);
  assert.doesNotMatch(portable, /:::board/);
  const blank = { type: "boardBlock", attrs: { mode: "whiteboard", data: { children: [] } } };
  assert.match(exportMarkdown({ type: "doc", content: [blank] }), /^:::board/);
  const doc = schema().nodeFromJSON(json);
  const buffer = await exportDocx("调研", doc);
  const word = await mammoth.extractRawText({ buffer });
  assert.match(word.value, /试用反馈[\s\S]*采访[\s\S]*约访七位用户[\s\S]*制定提纲/);
  const map = markdownToJson(md.replace("mindnote", "mindmap"));
  assert.equal(getRoot(map.content[1].attrs.data).pacView, "map");
});

test("整图粘贴保留布局、形状、连线和分支顺序，子树粘贴不注入根属性", () => {
  const source = { ...getRoot(createMindmapData()), pacTheme: "dusk", pacShape: "pill", branchShape: "polyline", rightNodeCount: 1 };
  const raw = encodeBranch(source);
  const copy = decodeBranch(raw, outline(source), true);
  assert.equal(copy.layout, "standard");
  assert.equal(copy.pacTheme, "dusk");
  assert.equal(copy.pacShape, "pill");
  assert.equal(copy.branchShape, "polyline");
  assert.equal(countRight(copy), 1);
  assert.notEqual(copy.id, source.id);
  assert.equal(decodeBranch(raw, outline(source)).layout, undefined);
  assert.equal(decodeBranch(raw.replace('"dusk"', '"__proto__"'), outline(source), true), null);
});

function receive(edits, data, root) {
  const incoming = edits.preview(data, root);
  if (!incoming) return;
  assert.deepEqual(edits.preview(data, root), incoming);
  assert.ok(edits.accept(incoming));
  assert.ok(!edits.accept(incoming));
  return incoming.merged;
}

test("移动目标被另一人删除时保留原分支、子树、关联线和新增内容", async () => {
  const { mergeMind } = await import("@t3tools/pac-mindmap/merge");
  const leaf = child("清单");
  const source = child("待办", [leaf]);
  const destination = child("待删除");
  const parent = child("归档", [destination]);
  const link = { ...child("进度"), pacRelations: [{ to: source.id }] };
  const root = asRoot(child("项目", [source, parent, link]), { layout: "standard", rightNodeCount: 1 });
  const mine = change(remove(root, destination.id), source.id, (n) => rename(n, "本周待办"));
  const added = child("新资料", [child("附件")]);
  const other = insert(move(root, source.id, destination.id, "inside"), destination.id, [added]);
  const merged = mergeMind(root, mine, other);
  assert.equal(locate(merged, destination.id), undefined);
  assert.equal(locate(merged, source.id).parent.id, root.id);
  assert.equal(label(locate(merged, source.id).node), "本周待办");
  assert.equal(locate(merged, leaf.id).parent.id, source.id);
  assert.deepEqual(locate(merged, link.id).node.pacRelations, link.pacRelations);
  assert.deepEqual(locate(merged, parent.id).node.children, [added]);
  assert.equal(merged.children[0].id, source.id);
  assert.equal(countRight(merged), 1);
  assert.equal(label(source), "待办");
});

test("连续本地编辑超过版本窗口仍能合并独立分支，不重放撤销和后续远端变更", async () => {
  const { withMindEdit } = await import("../src/shared/mindnotes.js");
  const { MindChanges } = await import("../src/client/mindmap/changes.ts");
  const base = createMindmapData();
  const root = getRoot(base);
  const [a, b] = root.children;
  const mine = new MindChanges(), undo = new MindChanges(), acknowledged = new MindChanges(), partial = new MindChanges();
  let data = base, current = root, first;
  for (let i = 1; i <= 32; i++) {
    const next = change(current, a.id, (n) => rename(n, "版本 " + i));
    const updated = withMindEdit(data, next);
    assert.ok(updated.pacMindEdits.length <= 16);
    for (const edits of [mine, undo, acknowledged, partial]) edits.record(data, current, updated, next);
    first ??= updated;
    data = updated;
    current = next;
  }
  const other = change(root, b.id, (n) => rename(n, "开发"));
  const both = receive(mine, withMindEdit(base, other), other);
  assert.deepEqual(both?.children.slice(0, 2).map(label), ["版本 32", "开发"]);
  assert.equal(receive(undo, first, getRoot(first)), undefined);
  const latest = change(current, a.id, (n) => rename(n, "后续改名"));
  const confirmed = withMindEdit(data, latest);
  assert.equal(receive(acknowledged, confirmed, latest), undefined);
  assert.equal(receive(acknowledged, data, current), undefined);
  const diverged = change(getRoot(first), b.id, (n) => rename(n, "另一个分支"));
  const pending = partial.preview(withMindEdit(first, diverged), diverged);
  assert.equal(pending.merged, undefined);
  assert.deepEqual(pending.drafts.map((draft) => draft.text), ["版本 32"]);
});

test("两边版本均超出可确认的共同历史时只恢复丢失的本地文字，不覆盖远端", async () => {
  const { withMindEdit } = await import("../src/shared/mindnotes.js");
  const { MindChanges } = await import("../src/client/mindmap/changes.ts");
  const edits = new MindChanges();
  let mine = createMindmapData(), theirs = mine;
  const [a, b] = getRoot(mine).children;
  for (let i = 1; i <= 20; i++) {
    const current = getRoot(mine);
    const next = change(current, a.id, (n) => annotate(rename(n, "本地 " + i), { description: "说明" }));
    const updated = withMindEdit(mine, next);
    edits.record(mine, current, updated, next);
    mine = updated;
    theirs = withMindEdit(theirs, change(getRoot(theirs), b.id, (n) => rename(n, "远端 " + i)));
  }
  const incoming = edits.preview(theirs, getRoot(theirs));
  assert.equal(incoming.merged, undefined);
  assert.deepEqual(incoming.drafts?.map((draft) => [draft.id, draft.text, draft.description]), [[a.id, "本地 20", "说明"]]);
  assert.ok(edits.accept(incoming));
  assert.equal(edits.preview(theirs, getRoot(theirs)), undefined);
  assert.equal(label(getRoot(theirs).children[1]), "远端 20");
});

test("文档的导图属性并发写入时只重放独立修改，后续更新和撤销不反弹", async () => {
  const { withMindEdit } = await import("../src/shared/mindnotes.js");
  const { MindChanges } = await import("../src/client/mindmap/changes.ts");
  const base = createMindmapData();
  const root = getRoot(base);
  const [a, b] = root.children;
  const first = change(root, a.id, (n) => rename(n, "我"));
  const mine = withMindEdit(base, first);
  const other = change(root, b.id, (n) => rename(n, "对方"));
  const remote = withMindEdit(base, other);
  const replay = new MindChanges();
  replay.record(base, root, mine, first);
  assert.equal(receive(replay, mine, first), undefined);
  const both = receive(replay, remote, other);
  assert.deepEqual(both.children.slice(0, 2).map(label), ["我", "对方"]);
  assert.equal(receive(replay, remote, other), undefined);
  const saved = withMindEdit(remote, both);
  replay.record(remote, other, saved, both);
  assert.equal(receive(replay, remote, other), undefined);
  replay.record(base, root, mine, first);
  assert.equal(receive(replay, withMindEdit(mine, root), root), undefined);
  replay.record(base, root, mine, first);
  const theirs = change(root, a.id, (n) => rename(n, "同一处更新"));
  const conflict = receive(replay, withMindEdit(base, theirs), theirs);
  assert.equal(conflict && label(conflict.children[0]), undefined);
});

test("三个窗口先后收到不同的胜出版本，第二次合并仍保留最初的共同版本", async () => {
  const { withMindEdit } = await import("../src/shared/mindnotes.js");
  const { MindChanges } = await import("../src/client/mindmap/changes.ts");
  const base = createMindmapData();
  const root = getRoot(base);
  const [a, b, c] = root.children;
  const mine = change(root, a.id, (n) => rename(n, "设计"));
  const other = change(root, b.id, (n) => rename(n, "开发"));
  const last = change(root, c.id, (n) => rename(n, "验收"));
  const firstData = withMindEdit(base, mine);
  const secondData = withMindEdit(base, other);
  const thirdData = withMindEdit(base, last);
  const edits = new MindChanges();
  edits.record(base, root, firstData, mine);
  const two = receive(edits, secondData, other);
  const twoData = withMindEdit(secondData, two);
  edits.record(secondData, other, twoData, two);
  const all = receive(edits, thirdData, last);
  assert.deepEqual(all?.children.slice(0, 3).map(label), ["设计", "开发", "验收"]);
  const allData = withMindEdit(thirdData, all);
  edits.record(thirdData, last, allData, all);
  assert.equal(receive(edits, thirdData, last), undefined, "撤销合并后不要复写");
  assert.equal(receive(edits, secondData, other), undefined);
});

test("新主题进入两个并发版本后，再次合并不会用占位文字覆盖刚输入的标题", async () => {
  const { withMindEdit } = await import("../src/shared/mindnotes.js");
  const { MindChanges } = await import("../src/client/mindmap/changes.ts");
  const base = createMindmapData();
  const root = getRoot(base);
  const [a, b, c] = root.children;
  const original = child("子主题");
  const added = insert(root, a.id, [original]);
  const draft = withMindEdit(base, added);
  const named = change(added, original.id, (n) => rename(n, "发布窗口"));
  const edits = new MindChanges();
  edits.observe(base, root);
  edits.record(draft, added, withMindEdit(draft, named), named);
  const other = change(root, b.id, (n) => rename(n, "开发"));
  const otherData = withMindEdit(base, other);
  const first = receive(edits, otherData, other);
  assert.equal(label(locate(first, original.id).node), "发布窗口");
  edits.record(otherData, other, withMindEdit(otherData, first), first);
  const parallel = change(insert(other, a.id, [original]), c.id, (n) => rename(n, "验收"));
  const merged = receive(edits, withMindEdit(otherData, parallel), parallel);
  assert.equal(label(locate(merged, original.id).node), "发布窗口");
  assert.deepEqual(merged.children.slice(1, 3).map(label), ["开发", "验收"]);
});

test("大纲拆分将引用和粘贴的链接移到对应文字，保留原节点说明、子树和新样式", async () => {
  const { commitDraft } = await import("@t3tools/pac-mindmap/draft");
  const ref = { kind: "doc", id: "plan", label: "排期" };
  const original = annotate(child("需求 @排期", [child("工单")]), {
    references: [ref], bold: true, description: "讨论记录", done: true,
  });
  const root = asRoot(child("会议", [original]));
  const draft = {
    id: original.id, initial: label(original), text: "需求 @排期 官网", references: [ref], initialRefs: [ref],
    pastedLink: { text: "官网", url: "https://example.org/" },
  };
  const fresh = change(root, original.id, (n) => annotate(n, { color: "#3366ff" }));
  const result = commitDraft(fresh, root.id, draft, { split: 2 });
  const [head, next] = result.root.children;
  assert.equal(label(head), "需求");
  assert.equal(head.id, original.id);
  assert.equal(head.children, original.children);
  assert.equal(head.pacNote.description, "讨论记录");
  assert.equal(head.pacNote.done, true);
  assert.equal(head.pacNote.references, undefined);
  assert.equal(label(next), "@排期 官网");
  assert.deepEqual(next.pacNote, { references: [ref], link: "https://example.org/", bold: true, color: "#3366ff" });
  const theirs = change(root, original.id, (n) => rename(n, "另一版本"));
  assert.equal(commitDraft(theirs, root.id, draft, { split: 2 }), undefined);
  assert.equal(commitDraft(theirs, root.id, { ...draft, text: "", fresh: true }, "removeEmpty"), undefined);
});

test("查找替换按字面值处理大小写、隐藏、聚焦和引用，提交前逐项检查原文", async () => {
  const { replacements, applyReplacements } = await import("@t3tools/pac-mindmap/replacements");
  const ref = { kind: "doc", id: "guide", label: "A+ 指南" };
  const first = annotate(child("A+ a+ @A+ 指南"), { references: [ref], description: "评审 A+" });
  const hidden = annotate(child("A+ 已结束"), { done: true });
  const part = { ...child("项目", [first, hidden]), isCollapsed: true };
  const another = child("A+ 其他");
  const root = asRoot(child("总览", [part, another]));
  const find = { query: "A+", scope: "all", sensitive: true, replace: true };
  const results = matching(part, find.query, true, find.scope, true);
  assert.deepEqual(results, [first]);
  const plan = replacements(part.id, results, find, "$&", true);
  assert.equal(plan.count, 2);
  assert.equal(plan.skipped, 1);
  const changed = applyReplacements(change(root, first.id, (item) => annotate(item, { bold: true })), plan);
  const topic = locate(changed, first.id).node;
  assert.equal(label(topic), "$& a+ @A+ 指南");
  assert.deepEqual(topic.pacNote, { ...first.pacNote, description: "评审 $&", bold: true });
  assert.equal(locate(changed, hidden.id).node, hidden);
  assert.equal(changed.children[1].data, another.data);
  assert.equal(changed.children[0].isCollapsed, true);
  assert.throws(() => applyReplacements(change(root, first.id, (n) => rename(n, "新版本")), plan), /变动/);
  assert.throws(() => applyReplacements(move(root, first.id, another.id, "inside"), plan), /变动/);
  assert.throws(() => applyReplacements(change(root, part.id, (n) => annotate(n, { done: true })), plan), /变动/);
  assert.throws(() => replacements(root.id, [first], find, "长".repeat(4096), true), /过长/);
  assert.throws(() => replacements(root.id, [child("A+")], find, "", false), /不能为空/);
});

test("多选按树顺序整理分支，格式只改选中项，移动及删除保留文档结构并拒绝过期确认", async () => {
  const { formatSelection, groupSelection, moveSelection, removeSelection, selection } = await import("@t3tools/pac-mindmap/selection");
  const root = createMindmapData().children[0];
  const [a, b, c, d] = root.children;
  const nested = a.children[0];
  const selected = selection(root, new Set([c.id, nested.id, a.id]));
  assert.deepEqual(selected.roots.map((entry) => entry.item), [a, c]);
  assert.equal(selected.covered.size, 6);
  assert.equal(selected.groupable, true);
  const marked = formatSelection(root, selected, { done: true, bold: true });
  assert.equal(locate(marked, a.id).node.pacNote.done, true);
  assert.equal(locate(marked, nested.id).node.pacNote.bold, true);
  assert.equal(locate(marked, a.children[1].id).node.pacNote, undefined);
  assert.equal(locate(marked, b.id).node, b);
  const grouped = groupSelection(root, selected);
  assert.deepEqual(grouped.root.children, [grouped.added, b, d]);
  assert.deepEqual(grouped.added.children, [a, c]);
  assert.equal(countRight(grouped.root), 2);
  assert.equal(getRoot({ children: [grouped.root] }), grouped.root);
  assert.equal(moveSelection(root, selected, nested.id, "inside"), root);
  const moved = moveSelection(root, selected, d.id, "inside");
  assert.deepEqual(moved.children.map((node) => node.id), [b.id, d.id]);
  assert.equal(countRight(moved), 1);
  assert.deepEqual(locate(moved, d.id).node.children.slice(-2), [a, c]);
  const current = insert(root, nested.id, [child("协作者新增")]);
  assert.equal(removeSelection(current, selected), current);
  const independent = insert(root, b.id, [child("协作者新增")]);
  const removed = removeSelection(independent, selected);
  assert.equal(label(removed.children[0].children.at(-1)), "协作者新增");
  assert.deepEqual(removed.children.map((node) => node.id), [b.id, d.id]);
  assert.equal(countRight(removed), 1);
  assert.equal(removeSelection(root, selection(root, new Set([root.id, b.id]))), root);
  assert.equal(groupSelection(root, selection(root, new Set([nested.id, b.id]))), undefined);
});

test("多分支剪贴板保留多行、格式、折叠和图片，重新分配 ID，拒绝标题不符的隐藏载荷", async () => {
  const { decodeBranches } = await import("@t3tools/pac-mindmap/model");
  const items = [child("一\n二", [child("三")]), child("四")];
  items[0].isCollapsed = true;
  items[0].pacNote = { description: "说明", done: true, bold: true };
  items[1].pacNote = { picture: { src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR6sAAAAASUVORK5CYII=", width: 90, height: 90 } };
  const encoded = encodeBranch(items);
  const text = "一 二\n\t三\n四";
  const copy = decodeBranches(encoded, text);
  assert.notEqual(copy[0].id, items[0].id);
  assert.notEqual(copy[0].children[0].id, items[0].children[0].id);
  assert.equal(copy[0].isCollapsed, true);
  assert.equal(encodeBranch(copy), encoded);
  assert.equal(decodeBranches(encoded, "伪装文本"), undefined);
  const map = decodeBranch(encoded, text, true);
  assert.equal(map.isRoot, true);
  assert.equal(map.children.length, 2);
  assert.equal(label(map.children[0]), "一\n二");
});

test("跨分支关联线随节点移动，FreeMind、复制和粘贴按新 ID 重新绑定，删除时清理无效连线", async () => {
  const { editMindmap, outlineSummary } = await import("@t3tools/pac-mindmap/edits");
  const { mergeMind } = await import("@t3tools/pac-mindmap/merge");
  const { decodeBranches } = await import("@t3tools/pac-mindmap/model");
  const root = getRoot(createMindmapData());
  const [a, b, c] = root.children;
  delete a.pacColor;
  delete b.pacColor;
  const style = { label: '排期 <A> & "B"', color: "#2478db", line: "solid", arrow: "both" };
  const edge = { op: "relate", id: a.id, targetId: b.id, ...style };
  const { root: linked } = editMindmap(root, [edge, { op: "relate", id: b.id, targetId: root.id }]);
  const links = (node) => outlineSummary(node).relations;
  assert.deepEqual(links(linked), [{ from: a.id, to: b.id, ...style }, { from: b.id, to: root.id }]);
  assert.equal(outlineSummary(linked, { topicId: a.id }).relations, undefined);
  assert.equal(outlineSummary(linked, { depth: 0 }).relations, undefined);
  const moved = editMindmap(linked, [{ op: "moveTopic", id: b.id, parentId: c.id }]).root;
  assert.deepEqual(links(moved), links(linked));
  assert.equal(links(editMindmap(moved, [{ op: "delete", id: c.id }]).root), undefined);
  const copy = duplicate(linked);
  assert.deepEqual(links(copy), [{ from: copy.children[0].id, to: copy.children[1].id, ...style },
    { from: copy.children[1].id, to: copy.id }]);
  const forest = linked.children.slice(0, 2);
  const pasted = decodeBranches(encodeBranch(forest), forest.map((item) => outline(item)).join("\n"));
  assert.deepEqual(pasted[0].pacRelations, [{ ...style, to: pasted[1].id }]);
  assert.equal(pasted[1].pacRelations, undefined);
  const partial = editMindmap(root, [{ ...edge, targetId: c.id }]).root;
  const merged = mergeMind(root, linked, partial);
  assert.deepEqual(links(merged).map(({ to }) => to), [b.id, c.id, root.id]);
  const changed = editMindmap(linked, [{ ...edge, label: "修改" }]).root;
  assert.equal(links(changed).length, 2);
  assert.equal(links(changed)[0].label, "修改");
  const cleared = editMindmap(changed, [{ ...edge, op: "unrelate" }]).root;
  assert.equal(links(cleared).length, 1);
  for (const patch of [{ targetId: a.id }, { targetId: "missing" }, { label: "X".repeat(81) },
    { color: "url(https://example.org)" }, { line: "unsupported" }, { arrow: "unsupported" }]) {
    assert.throws(() => editMindmap(root, [{ ...edge, ...patch }]), /关联线/);
  }
  const win = new Window();
  try {
    const xml = toFreeMind(linked);
    const parse = (value) => fromFreeMind(value, new win.DOMParser());
    const back = parse(xml);
    assert.equal(getRoot({ children: [back] }), back);
    assert.notEqual(back.id, linked.id);
    assert.deepEqual(links(back), [{ from: back.children[0].id, to: back.children[1].id, ...style },
      { from: back.children[1].id, to: back.id }]);
    assert.throws(() => parse(xml.replace(/DESTINATION="[^"]+"/, 'DESTINATION="unknown"')), /目标主题/);
  } finally { await win.happyDOM.close(); }
});
