import assert from "node:assert/strict";
import test from "node:test";
import { makeMindMap, mindScene, mindTreeExtent } from "../src/shared/elements.js";
import { applyOps, mergeElements, summarizeBoard } from "../src/shared/ops.js";
import { parseMarkdown } from "../src/shared/markdown.js";
import { renderBoardSvg } from "../src/shared/svg.js";
import { outlineSummary } from "@t3tools/pac-mindmap/edits";
import { Resvg } from "@resvg/resvg-js";

const build = (layout = "standard") => makeMindMap({
  root: parseMarkdown("# 里程碑\n- 设计\n  - [x] 草案\n    > 研发评审\n  - 高保真\n- 发布\n  - 灰度\n- 复盘"),
  layout, theme: "forest", line: "polyline", view: "map",
});
const update = (root, ops) => applyOps([root], ops).children[0];
const patch = (id, fields) => ({ op: "update", id, patch: fields });
const move = (id, parentId, index) => ({ op: "moveTopic", id, parentId, index });
const ids = (node) => [node.id, ...node.children.flatMap(ids)];
const text = (node) => node.data.topic.children[0].text;

test("Agent 用大纲创建导图、更新资料、移动分支，拒绝循环及危险内容并保持批次原子性", () => {
  const base = build();
  const [a, b] = base.children;
  assert.equal(base.rightNodeCount, 2);
  assert.deepEqual(a.children[0].pacNote, { done: true, description: "研发评审" });
  const updated = update(base, [
    patch(a.id, { text: "原型", note: { link: "https://example.org", bold: true }, folded: true }),
    patch(a.children[0].id, { note: { done: false, icon: "💡" } }),
    move(b.id, a.id, 0),
    { op: "addChild", parentId: b.id, outline: { text: "检查", note: { description: "回归" }, children: ["测试"] } },
  ]);
  const node = updated.children[0];
  assert.equal(updated.rightNodeCount, 1);
  assert.equal(node.isCollapsed, false);
  assert.equal(node.children[0].children[1].pacNote.description, "回归");
  assert.equal(node.children[1].pacNote.done, undefined);
  assert.equal(node.children[1].pacNote.description, "研发评审");
  const summary = summarizeBoard({ children: [updated] }).elements[0];
  assert.match(summary.outline, /💡 草案/);
  assert.match(summary.outline, /研发评审/);
  assert.match(summary.outline, /https:\/\/example.org\//);
  assert.equal(summary.layout, "standard");
  assert.equal(summary.theme, "forest");
  assert.throws(() => update(base, [patch(a.id, { text: "改名" }), move(a.id, a.children[0].id)]), /后代/);
  assert.throws(() => update(base, [move(base.id, b.id)]));
  assert.throws(() => update(base, [patch(a.id, { note: { link: "javascript:alert(1)" } })]));
  assert.throws(() => update(base, [patch(a.id, { note: { picture: { src: "file:///tmp/asset" } } })]));
  assert.equal(text(base.children[0]), "设计");
  assert.ok(base.children[0].children[0].pacNote.done);
});

test("同时改不同主题与相同主题的不同字段，保存冲突后两边的资料都保留", () => {
  const root = build();
  const [a, b] = root.children;
  const mine = update(root, [
    patch(a.id, { text: "交互", note: { done: true } }),
    { op: "addChild", parentId: a.id, text: "我的任务" },
  ]);
  const remote = update(root, [
    patch(a.id, { text: "视觉", note: { description: "对照原稿" } }),
    patch(b.id, { text: "上线" }),
    { op: "addChild", parentId: a.id, text: "同事的任务" },
  ]);
  const [merged] = mergeElements([root], [mine], [remote]);
  assert.equal(text(merged.children[0]), "交互");
  assert.equal(text(merged.children[1]), "上线");
  assert.deepEqual(merged.children[0].pacNote, { done: true, description: "对照原稿" });
  assert.deepEqual(merged.children[0].children.map(text).sort(), ["草案", "高保真", "我的任务", "同事的任务"].sort());
  assert.equal(mine.children[0].pacNote.description, undefined);
  assert.equal(text(remote.children[0]), "视觉");
});

test("并发移动分支和编辑不会丢失文字或重复节点，交叉移动不会产生循环", () => {
  const root = build();
  const [a, b, c] = root.children;
  const mine = update(root, [move(a.id, b.id, 0)]);
  const remote = update(root, [patch(a.id, { text: "确认" }), move(c.id, b.id, 1)]);
  const [merged] = mergeElements([root], [mine], [remote]);
  assert.equal(merged.children.length, 1);
  assert.equal(text(merged.children[0].children[0]), "确认");
  assert.deepEqual(ids(merged).sort(), ids(root).sort());
  const [crossed] = mergeElements([root], [mine], [update(root, [move(b.id, a.id), patch(c.id, { text: "验收" })])]);
  assert.deepEqual(ids(crossed).sort(), ids(root).sort());
  assert.equal(crossed.children[0].id, b.id);
  assert.equal(text(crossed.children[1]), "验收");
});

for (const layout of ["standard", "left", "right", "downward"]) {
  test("服务端 " + layout + " 导图的长文字、折叠、描述和图片不相交并可栅格化", () => {
    const base = build(layout);
    const [a, b] = base.children;
    const src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
    const root = update(base, [
      patch(a.id, { text: "带有换行的产品计划与说明".repeat(6), note: { picture: { src, width: 128, height: 78 }, size: 24 } }),
      patch(b.id, { folded: true }),
    ]);
    const { scene } = mindScene(root);
    const branch = outlineSummary(root, { topicId: a.id, depth: 0 });
    assert.deepEqual(branch.outline.note.picture, { width: 128, height: 78 });
    assert.ok(!JSON.stringify(branch).includes(src));
    assert.equal(branch.outline.childCount, 2);
    const { svg, width, height } = renderBoardSvg([root]);
    assert.ok(svg.includes("研发评审") && svg.includes(src) && svg.includes("line-through"));
    assert.ok(!svg.includes("灰度"));
    assert.equal(scene.vertical, layout === "downward");
    assert.ok(width > mindTreeExtent(root).width && height > mindTreeExtent(root).height);
    for (const u of scene.boxes) for (const v of scene.boxes) if (u !== v) {
      assert.ok(Math.abs(u.x - v.x) >= (u.width + v.width) / 2 || Math.abs(u.y - v.y) >= (u.height + v.height) / 2);
    }
    const png = new Resvg(svg, { fitTo: { mode: "width", value: 400 } }).render().asPng();
    assert.equal(png.toString("ascii", 1, 4), "PNG");
  });
}

import { applyMindPatch, mindPatch } from "../src/shared/mindPatch.js";

test("大图增量保存保留图片、顺序、移动和删除，拒绝跨树、重复和循环引用", () => {
  const src = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==";
  const root = build();
  const [a, b, c] = root.children;
  a.pacNote = { picture: { src, width: 220, height: 80 } };
  const extra = { type: "geometry", id: "unrelated" };
  const next = update(root, [
    patch(a.id, { text: "评审", note: { done: true } }),
    move(b.id, a.id),
    { op: "addChild", parentId: root.id, text: "延期" },
    { op: "delete", id: c.id },
  ]);
  const delta = mindPatch([root, extra], [next, extra]);
  assert.ok(!JSON.stringify(delta).includes(src));
  assert.deepEqual(applyMindPatch([root, extra], delta), [next, extra]);
  assert.equal(a.pacNote.picture.src, src);
  const without = update(next, [patch(a.id, { note: { picture: null } })]);
  assert.deepEqual(applyMindPatch([next], mindPatch([next], [without])), [without]);
  assert.deepEqual(applyMindPatch([without], mindPatch([without], [next])), [next]);
  assert.equal(mindPatch([root, extra], [next, { ...extra, stroke: "red" }]), null);
  assert.equal(mindPatch([root], [{ ...root, shape: "unsupported" }]), null);
  for (const order of [[a.id, a.id], [root.id], [extra.id], ["missing"]]) {
    assert.throws(() => applyMindPatch([root, extra], { rootId: root.id, edits: [{ id: root.id, order }] }), /无效/);
  }
  assert.throws(() => applyMindPatch([root], { ...delta, edits: [...delta.edits, ...delta.edits] }), /无效/);
});

test("关联线只在同图内连接可见端点，摘要、缩略图和整图导出遵循折叠与文本转义", () => {
  const map = build();
  const other = build("left");
  const [a, b] = map.children;
  const first = a.children[0];
  const op = { op: "relate", id: first.id, targetId: b.id, label: "先验 A & B", color: "#138271", arrow: "both" };
  assert.throws(() => applyOps([map, other], [{ ...op, targetId: other.id }]), /同一张/);
  const linked = update(map, [op]);
  const { scene } = mindScene(linked);
  const [arc] = scene.relations;
  assert.equal(arc.from, first.id);
  assert.equal(arc.edge.to, b.id);
  assert.equal(arc.shown, op.label);
  assert.ok(arc.bound.left >= scene.left && arc.bound.right <= scene.left + scene.width);
  assert.ok(arc.bound.top >= scene.top && arc.bound.bottom <= scene.top + scene.height);
  assert.ok(!arc.d.includes("NaN"));
  const svg = renderBoardSvg([linked]).svg;
  assert.match(svg, /先验 A &amp; B/);
  assert.match(svg, /stroke="#138271"/);
  assert.ok(new Resvg(svg).render().asPng().length > 100);
  const folded = update(linked, [patch(a.id, { folded: true })]);
  assert.equal(mindScene(folded).scene.relations.length, 0);
  assert.equal(outlineSummary(folded).relations.length, 1);
  assert.ok(!renderBoardSvg([folded]).svg.includes("先验"));
  const moved = update(linked, [move(b.id, a.id, 0)]);
  assert.equal(mindScene(moved).scene.relations[0].edge.to, b.id);
  assert.equal(mindScene(update(moved, [{ op: "unrelate", id: first.id, targetId: b.id }])).scene.relations.length, 0);
  const removed = update(moved, [{ op: "delete", id: b.id }]);
  assert.equal(removed.children[0].children[0].pacRelations, undefined);
  assert.equal(map.children[0].children[0].pacRelations, undefined);
});

test("协作位置只在同一张导图内广播，忽略过期序号、其他身份和草稿内容，离开即清除", async () => {
  const { mindPresence } = await import("../src/server/mind-presence.js");
  const presence = mindPresence();
  function connect(board, root, name) {
    const events = [];
    const visitor = { id: name, kind: "user", label: name };
    const leave = presence.join(board, root, visitor, (type, data) => events.push({ type, data }));
    const { session } = events[0].data;
    const report = (seq, topicId, who = visitor, target = board) => presence.update(target, who, {
      session, seq, topicId, text: "私密草稿", name: "冒用身份",
    });
    return { leave, events, report, visitor, session };
  }
  const a = connect("project", "map1", "小林");
  const b = connect("project", "map1", "小周");
  const c = connect("project", "map2", "另一张图");
  const d = connect("copy", "map1", "另一块画板");
  assert.equal(a.report(1, "draft"), true);
  const peers = (user) => user.events.at(-1).data.peers;
  assert.equal(a.events.at(-1).data.shared, true);
  assert.equal(c.events.at(-1).data.shared, false);
  const remote = peers(b)[0];
  assert.deepEqual(remote, { topicId: "draft", name: "小林", client: remote.client });
  assert.ok(remote.client && remote.client !== a.session);
  assert.ok(!JSON.stringify(b.events).includes(a.session));
  for (const other of [a, c, d]) assert.deepEqual(peers(other), []);
  assert.equal(a.report(2, "new", b.visitor), false);
  assert.equal(a.report(2, "new", a.visitor, "copy"), false);
  assert.equal(a.report(2, "invalid topic id"), false);
  assert.equal(a.report(5, null), true);
  assert.equal(a.report(4, "stale"), false);
  assert.deepEqual(peers(b), []);
  assert.equal(a.report(6, "another"), true);
  assert.equal(peers(b).length, 1);
  a.leave();
  assert.equal(b.events.at(-1).data.shared, false);
  assert.deepEqual(peers(b), []);
  assert.equal(a.report(7, "old"), false);
  b.leave(); c.leave(); d.leave();
});

test("长导图在测量前仅挂载中心主题，定位、搜索和全图导出仍有完整布局", async () => {
  const { visibleScene, layout } = await import("@t3tools/pac-mindmap/layout");
  const { child, asRoot } = await import("@t3tools/pac-mindmap/model");
  const root = asRoot(child("计划", Array.from({ length: 30 }, (_, i) =>
    child("阶段" + i, Array.from({ length: 30 }, (_, j) => child("主题" + i + "-" + j))))));
  const last = root.children.at(-1).children.at(-1);
  const scene = layout(root, new Map(), (text) => text.length * 14);
  const camera = { x: 0, y: 0, zoom: 1 };
  const first = visibleScene(scene, camera, { width: 0, height: 0 });
  assert.deepEqual(first.boxes.map((box) => box.item.id), [root.id]);
  assert.equal(first.byId.get(last.id).item, last);
  assert.equal(first.edges.length, 0);
  const view = visibleScene(scene, camera, { width: 640, height: 500 }, last.id);
  assert.ok(view.boxes.length < 100);
  assert.ok(view.boxes.includes(scene.byId.get(last.id)));
  assert.equal(scene.boxes.length, 931);
  assert.equal(visibleScene(scene, { ...camera, zoom: .001 }, { width: 640, height: 480 }), scene);
});

test("隐藏完成项时缩进、排序和删除后的选择都按可见同级定位", async () => {
  const { layout, visibleSiblings } = await import("@t3tools/pac-mindmap/layout");
  const { annotate, asRoot, child, locate, move } = await import("@t3tools/pac-mindmap/model");
  const root = asRoot(child("计划", [
    annotate(child("隐藏"), { done: true }), child("设计"), annotate(child("已完成"), { done: true }), child("开发"),
  ]));
  const [, a, hidden, b] = root.children;
  const scene = layout(root, new Map(), () => 30, false, undefined, true);
  const first = visibleSiblings(scene.byId.get(a.id));
  const last = visibleSiblings(scene.byId.get(b.id));
  assert.equal(first.prev, undefined);
  assert.equal(first.next, b);
  assert.equal(last.prev, a);
  assert.equal(last.next, undefined);
  assert.equal(visibleSiblings(scene.byId.get(root.id)), undefined);
  const moved = move(root, b.id, last.prev.id, "inside");
  assert.equal(locate(moved, b.id).parent.id, a.id);
  assert.equal(visibleSiblings(layout(root, new Map(), () => 30).byId.get(b.id)).prev, hidden);
});

test("隐藏完成项时仍能查找和替换已完成的聚焦根与可见后代", async () => {
  const { annotate, asRoot, change, child, label, matching } = await import("@t3tools/pac-mindmap/model");
  const { replacements, applyReplacements } = await import("@t3tools/pac-mindmap/replacements");
  const hidden = annotate(child("工作 B", [child("工作 B1")]), { done: true });
  const root = asRoot(child("计划", [annotate(child("工作 A", [hidden, child("工作 C")]), { done: true })]));
  const branch = root.children[0];
  const find = { query: "工作", sensitive: false, scope: "all", replace: true };
  assert.deepEqual(matching(root, find.query, true), []);
  const hits = matching(branch, find.query, true);
  assert.deepEqual(hits.map(label), ["工作 A", "工作 C"]);
  const plan = replacements(branch.id, hits, find, "任务", true, branch.pacNote.done);
  const updated = applyReplacements(root, plan).children[0];
  assert.equal(label(updated), "任务 A");
  assert.equal(updated.children[0], hidden);
  assert.equal(label(updated.children[1]), "任务 C");
  const reopened = change(root, branch.id, (item) => annotate(item, { done: false }));
  assert.throws(() => applyReplacements(reopened, plan), /变动/);
});

test("四种布局的方向键按父子和同层关系移动，忽略折叠与隐藏内容，不跨到另一侧", async () => {
  const { layout, neighbor, outward } = await import("@t3tools/pac-mindmap/layout");
  const { child, asRoot } = await import("@t3tools/pac-mindmap/model");
  const tree = child("发布", [
    child("需求", Array.from({ length: 9 }, (_, i) => child("任务" + i))),
    { ...child("已完成"), pacNote: { done: true } },
    child("设计", [child("细节")]), child("开发"), child("验收"),
  ]);
  for (const kind of ["right", "left", "standard", "downward"]) {
    const root = asRoot(tree, { layout: kind });
    const scene = layout(root, new Map(), (text) => text.length * 14, false, undefined, true);
    const [center] = scene.boxes;
    const [a, b, c] = center.children;
    const [enter, back, next, prev] = kind === "downward" ? ["Down", "Up", "Right", "Left"]
      : kind === "left" ? ["Left", "Right", "Down", "Up"] : ["Right", "Left", "Down", "Up"];
    const step = (box, arrow) => neighbor(scene, box, "Arrow" + arrow);
    assert.equal(step(a.children[8], back), a);
    assert.equal(step(a, enter), a.children[4]);
    assert.equal(step(a, back), center);
    assert.equal(step(a, next), b);
    assert.equal(step(b, prev), a);
    assert.equal(step(a.children[8], next), b.children[0]);
    assert.equal(step(b, next), kind === "standard" ? undefined : c);
    assert.equal(step(c, kind === "standard" ? "Right" : back), center);
    if (kind === "standard") assert.equal(step(center, "Left"), c);
    const folded = layout(root, new Map([[a.item.id, true]]), () => 30);
    const branch = folded.byId.get(a.item.id);
    assert.equal(outward(folded, branch, "Arrow" + enter), true);
    assert.equal(neighbor(folded, branch, "Arrow" + enter), undefined);
    assert.equal(neighbor(folded, branch, "Arrow" + back), folded.boxes[0]);
  }
});
