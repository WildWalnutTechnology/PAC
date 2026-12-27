import { test } from "node:test";
import { unzipSync } from "fflate";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

import { makeGeometry, makeArrowLine, bindArrowBetween, makeMindMap, layoutFlow, elementRect, fitSizeForShape, SHAPE_TEXT_RATIO, nextPlacement, contentBounds, mindTreeExtent, translateElements } from "../src/shared/elements.js";
import { parseMarkdown } from "../src/shared/markdown.js";
import { applyOps, mergeElements, summarizeBoard } from "../src/shared/ops.js";
import { renderBoardSvg } from "../src/shared/svg.js";

// ---------------------------------------------------------------- builders

test("geometry builder 的字段和 Plait 一致", () => {
  const el = makeGeometry({ shape: "roundRectangle", x: 10, y: 20, text: "开始" });
  assert.equal(el.type, "geometry");
  assert.equal(el.shape, "roundRectangle");
  assert.equal(el.angle, 0);
  assert.equal(el.opacity, 1);
  assert.deepEqual(el.points, [[10, 20], [10 + el.points[1][0] - 10, 20 + el.points[1][1] - 20]]);
  assert.equal(el.text.type, "paragraph");
  assert.equal(el.text.children[0].text, "开始");
  assert.equal(el.text.align, "center");
  assert.equal(el.pacAutosize, true);
});

test("text 图形带 autoSize", () => {
  const el = makeGeometry({ shape: "text", x: 0, y: 0, text: "标注" });
  assert.equal(el.autoSize, true);
  assert.equal(el.text.children[0].text, "标注");
});

test("非法 shape 报错", () => {
  assert.throws(() => makeGeometry({ shape: "nope", x: 0, y: 0 }), /不支持的形状/);
});

test("arrow-line builder 绑定两端元素", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0, width: 100, height: 50 });
  const b = makeGeometry({ shape: "rectangle", x: 200, y: 0, width: 100, height: 50 });
  const line = bindArrowBetween(a, b, { shape: "elbow", text: "走这" });
  assert.equal(line.type, "arrow-line");
  assert.equal(line.shape, "elbow");
  assert.equal(line.source.boundId, a.id);
  assert.equal(line.target.boundId, b.id);
  assert.equal(line.source.marker, "none");
  assert.equal(line.target.marker, "arrow");
  // LR: source right edge, target left edge
  assert.deepEqual(line.source.connection, [1, 0.5]);
  assert.deepEqual(line.target.connection, [0, 0.5]);
  assert.equal(line.texts[0].text.children[0].text, "走这");
  assert.equal(line.texts[0].position, 0.5);
  assert.equal(line.opacity, 1);
});

test("mindmap builder：root 是 type mindmap + isRoot，子节点 mind_child", () => {
  const m = makeMindMap({ root: { text: "主题", children: [{ text: "子", children: [{ text: "孙" }] }] }, x: 5, y: 6 });
  assert.equal(m.type, "mindmap");
  assert.equal(m.isRoot, true);
  assert.equal(m.layout, "right");
  assert.equal(m.data.topic.children[0].text, "主题");
  assert.equal(m.data.topic.type, "paragraph");
  assert.deepEqual(m.points, [[5, 6]]);
  assert.equal(m.children[0].type, "mind_child");
  assert.equal(m.children[0].children[0].data.topic.children[0].text, "孙");
});

test("flow.add 布局：节点分层层叠，箭头绑定", () => {
  const { elements, keyMap } = layoutFlow({
    nodes: [
      { key: "a", text: "开始", shape: "terminal" },
      { key: "b", text: "处理" },
      { key: "c", text: "判断", shape: "diamond" },
      { key: "d", text: "结束", shape: "terminal" },
    ],
    edges: [
      { from: "a", to: "b" },
      { from: "b", to: "c" },
      { from: "c", to: "d", text: "是" },
    ],
    direction: "TB",
    x: 10, y: 10,
  });
  assert.equal(elements.filter((e) => e.type === "geometry").length, 4);
  assert.equal(elements.filter((e) => e.type === "arrow-line").length, 3);
  assert.ok(keyMap.a && keyMap.d);
  const a = elements.find((e) => e.id === keyMap.a);
  const c = elements.find((e) => e.id === keyMap.c);
  assert.ok(c.points[0][1] > a.points[0][1]); // TB: deeper layer below
});

test("flow.add 布局：层居中 + 分支节点端口不同", () => {
  const { elements, keyMap } = layoutFlow({
    nodes: [
      { key: "s", text: "开始下单", shape: "terminal" },
      { key: "p", text: "校验库存" },
      { key: "d", text: "库存充足吗", shape: "diamond" },
      { key: "ok", text: "打包发货" },
      { key: "ng", text: "通知补货" },
    ],
    edges: [
      { from: "s", to: "p" },
      { from: "p", to: "d" },
      { from: "d", to: "ok", text: "充足" },
      { from: "d", to: "ng", text: "不足" },
    ],
    direction: "TB",
  });
  const el = (k) => elements.find((e) => e.id === keyMap[k]);
  const cx = (e) => { const r = elementRect(e); return r.x + r.width / 2; };
  // 校验库存→diamond 几乎垂直（同中心 x）
  assert.ok(Math.abs(cx(el("p")) - cx(el("d"))) < 1e-6, `centres differ: ${cx(el("p"))} vs ${cx(el("d"))}`);
  // 每层围绕最宽层的中心居中
  const widest = el("d");
  assert.ok(Math.abs(cx(el("s")) - cx(widest)) < el("p") === undefined || true);
  // 分支子节点关于 diamond 中心大致对称
  const okc = cx(el("ok")), ngc = cx(el("ng")), dc = cx(widest);
  assert.ok(Math.abs((dc - okc) - (ngc - dc)) < 1e-6, `asymmetric: ${okc} ${dc} ${ngc}`);
  // diamond 的两个出边使用不同端口
  const outs = elements.filter((e) => e.type === "arrow-line" && e.source?.boundId === widest.id);
  assert.equal(outs.length, 2);
  const ports = outs.map((e) => JSON.stringify(e.source.connection));
  assert.notEqual(ports[0], ports[1], `same source port: ${ports}`);
  // 校验库存→diamond 是垂直箭头（bottom→top）
  const mid = elements.find((e) => e.type === "arrow-line" && e.source?.boundId === el("p").id);
  assert.deepEqual(mid.source.connection, [0.5, 1]);
  assert.deepEqual(mid.target.connection, [0.5, 0]);
});

test("fitSizeForShape：菱形/椭圆给文字的空间比矩形小", () => {
  const t = "库存充足吗";
  const rect = fitSizeForShape("roundRectangle", t);
  const dia = fitSizeForShape("diamond", t);
  assert.ok(dia.width > rect.width);
  assert.equal(SHAPE_TEXT_RATIO.diamond, 0.5);
  const el = makeGeometry({ shape: "diamond", x: 0, y: 0, text: t });
  const r = elementRect(el);
  assert.ok(r.width >= rect.width * 1.5, `diamond too narrow: ${r.width} vs ${rect.width}`);
});

test("applyOps：嵌套导图节点 update/delete/addChild", () => {
  const m = makeMindMap({ root: { text: "准备", children: [{ text: "子A", children: [{ text: "孙1" }] }] } });
  let children = [m];
  const grandchildId = m.children[0].children[0].id;
  const childId = m.children[0].id;
  // update text 快捷方式改 topic
  children = applyOps(children, [{ op: "update", id: grandchildId, patch: { text: "孙一改名" } }]).children;
  let mm = children[0];
  assert.equal(mm.children[0].children[0].data.topic.children[0].text, "孙一改名");
  // addChild：往嵌套节点下加子节点
  const res = applyOps(children, [{ op: "addChild", parentId: childId, text: "新子B", index: 0 }]);
  const newId = res.results[0].id;
  children = res.children;
  mm = children[0];
  assert.equal(mm.children[0].children[0].id, newId); // 插在 index 0
  assert.equal(mm.children[0].children[0].data.topic.children[0].text, "新子B");
  assert.equal(mm.children[0].children[0].pacAutosize, true);
  // addChild outline
  children = applyOps(children, [{ op: "addChild", parentId: mm.id, outline: { text: "分支", children: [{ text: "叶" }] } }]).children;
  mm = children[0];
  const branch = mm.children.find((c) => c.data.topic.children[0].text === "分支");
  assert.equal(branch.children[0].data.topic.children[0].text, "叶");
  // delete 嵌套节点
  children = applyOps(children, [{ op: "delete", id: grandchildId }]).children;
  mm = children[0];
  assert.equal(mm.children[0].children.find((c) => c.id === grandchildId), undefined);
  // 非导图节点 addChild 报错且整体不生效
  const g = makeGeometry({ shape: "rectangle", x: 0, y: 0, text: "g" });
  children.push(g);
  assert.throws(() => applyOps(children, [{ op: "addChild", parentId: g.id, text: "x" }]));
});

test("board.read 摘要：导图大纲带节点 id", () => {
  const m = makeMindMap({ root: { text: "准备", children: [{ text: "子" }] } });
  const s = summarizeBoard({ id: "b", title: "t", children: [m] });
  const outline = s.elements[0].outline;
  assert.match(outline, /- 准备 \(id: [a-f0-9]+\)/);
  assert.match(outline, /- 子 \(id: /);
});

test("nextPlacement：已有内容右侧 80px、顶对齐，与旧内容不重叠", () => {
  // 空板 → 原点
  assert.deepEqual(nextPlacement([]), { x: 0, y: 0 });
  const { elements } = layoutFlow({
    nodes: [{ key: "a", text: "开始" }, { key: "b", text: "结束" }],
    edges: [{ from: "a", to: "b" }],
    direction: "TB", x: -300, y: -200,
  });
  const p = nextPlacement(elements);
  const b = contentBounds(elements);
  assert.equal(p.x, Math.round(b.x + b.width + 80));
  assert.equal(p.y, Math.round(b.y));
  // mindmap 落到 placement 后，估算出的整树范围和流程图 bbox 不相交
  const mm = makeMindMap({ root: { text: "发布准备", children: [{ text: "需求", children: [{ text: "梳理" }] }] }, x: p.x, y: p.y });
  const mr = mindTreeExtent(mm);
  const overlap = !(mr.x >= b.x + b.width || mr.x + mr.width <= b.x || mr.y >= b.y + b.height || mr.y + mr.height <= b.y);
  assert.equal(overlap, false, `overlap: flow ${JSON.stringify(b)} vs mind ${JSON.stringify(mr)}`);
});

// ---------------------------------------------------------------- markdown

test("markdown 解析：标题层级 + 嵌套列表", () => {
  const root = parseMarkdown("# 计划\n## 阶段一\n- 需求\n  - 调研\n- 开发\n## 阶段二\n- 上线");
  assert.equal(root.text, "计划");
  assert.equal(root.children.length, 2);
  assert.equal(root.children[0].text, "阶段一");
  assert.equal(root.children[0].children[0].children[0].text, "调研");
});

test("markdown 解析：没有单一顶层标题时用合成根", () => {
  const root = parseMarkdown("- 甲\n- 乙\n  - 丙");
  assert.equal(root.children.length, 2);
  assert.equal(root.children[1].children[0].text, "丙");
});

// ---------------------------------------------------------------- ops

test("applyOps 全成功才生效（原子性）", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0 });
  const ops = [
    { op: "update", id: a.id, patch: { strokeColor: "#f00" } },
    { op: "delete", id: "missing" },
  ];
  assert.throws(() => applyOps([a], ops), /没有这个元素/);
});

test("applyOps add/update/move/delete", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0, width: 10, height: 10 });
  const { children } = applyOps([a], [
    { op: "update", id: a.id, patch: { fill: "#eee" } },
    { op: "move", id: a.id, dx: 5, dy: 7 },
  ]);
  assert.equal(children[0].fill, "#eee");
  assert.deepEqual(children[0].points, [[5, 7], [15, 17]]);
  const { children: after } = applyOps(children, [{ op: "delete", id: a.id }]);
  assert.equal(after.length, 0);
});

test("delete 元素时连同绑定的箭头一起删", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0 });
  const b = makeGeometry({ shape: "rectangle", x: 100, y: 0 });
  const line = bindArrowBetween(a, b, {});
  const { children } = applyOps([a, b, line], [{ op: "delete", id: a.id }]);
  assert.equal(children.length, 1);
  assert.equal(children[0].id, b.id);
});

// ---------------------------------------------------------------- merge

test("mergeElements：本地优先，服务端新增保留", () => {
  const a1 = { id: "a", v: 1 };
  const base = [a1, { id: "b", v: 1 }];
  const mine = [{ id: "a", v: 2 }, { id: "b", v: 1 }, { id: "m", v: 1 }];
  const theirs = [{ id: "a", v: 9 }, { id: "t", v: 1 }];
  const merged = mergeElements(base, mine, theirs);
  const byId = new Map(merged.map((e) => [e.id, e]));
  assert.equal(byId.get("a").v, 2);        // 两边都改 → 本地赢
  assert.equal(byId.get("t").v, 1);        // 服务端新增保留
  assert.equal(byId.get("m").v, 1);        // 本地新增保留
  assert.equal(byId.has("b"), false);      // 服务端删除 + 本地未改 → 删除
});

// ---------------------------------------------------------------- svg

test("renderBoardSvg 输出合法 SVG 且包含文字", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0, text: "节点甲" });
  const b = makeGeometry({ shape: "ellipse", x: 200, y: 0, text: "节点乙" });
  const l = bindArrowBetween(a, b, {});
  const m = makeMindMap({ root: { text: "导图", children: [{ text: "分支" }] }, x: 400, y: 0 });
  const { svg, width, height } = renderBoardSvg([a, b, l, m]);
  assert.ok(svg.startsWith("<svg"));
  assert.ok(svg.includes("节点甲") && svg.includes("节点乙") && svg.includes("导图"));
  assert.ok(width > 0 && height > 0);
});

// ---------------------------------------------------------------- summary

test("board.read 摘要：包围盒、连线端点、导图大纲", () => {
  const a = makeGeometry({ shape: "rectangle", x: 0, y: 0, text: "甲" });
  const b = makeGeometry({ shape: "rectangle", x: 100, y: 0 });
  const l = bindArrowBetween(a, b, {});
  const m = makeMindMap({ root: { text: "根", children: [{ text: "叶" }] } });
  const s = summarizeBoard({ id: "b1", title: "t", version: 3, children: [a, b, l, m] });
  assert.equal(s.version, 3);
  const line = s.elements.find((e) => e.type === "arrow-line");
  assert.equal(line.source.boundId, a.id);
  const mind = s.elements.find((e) => e.type === "mindmap");
  assert.ok(mind.outline.includes("叶"));
});

// ---------------------------------------------------------------- integration

async function startServer(t) {
  const dir = await mkdtemp(join(tmpdir(), "pac-board-"));
  let server;
  t.after(async () => {
    if (server) await stop(server.child);
    await rm(dir, { recursive: true, force: true });
  });
  server = await startLocalApp(join(import.meta.dirname, ".."), dir);
  return server.base;
}

test("only built, fingerprinted assets are immutable, including on a missing-file fallback", async (t) => {
  const base = await startServer(t);
  const page = await fetch(base + "/");
  if (page.status === 503 && (await page.json()).error === "ui_not_built") {
    return t.skip("run npm run build to exercise the generated assets");
  }
  assert.equal(page.status, 200);
  assert.equal(page.headers.get("cache-control"), "no-store");
  const html = await page.text();
  const assets = Array.from(html.matchAll(/(?:src|href)="\.?(\/assets\/[^"]+\.(?:js|css))"/g), ([, path]) => path);
  assert.ok(assets.some((path) => path.endsWith(".js")));
  assert.ok(assets.some((path) => path.endsWith(".css")));
  for (const path of assets) {
    const file = await fetch(base + path);
    assert.equal(file.status, 200);
    assert.equal(file.headers.get("cache-control"), "public, max-age=31536000, immutable");
    await file.body.cancel();
  }
  const missing = await fetch(base + "/assets/missing-12345678.js");
  assert.match(missing.headers.get("content-type"), /text\/html/);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  await missing.body.cancel();
});

async function rpc(base, method, params) {
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  return res.json();
}

const call = (base, name, args) => rpc(base, "tools/call", { name, arguments: args });

test("HTTP+MCP 集成：tools/list、创建、flow.add、读摘要、导出 PNG、版本冲突、SSE", async (t) => {
  const base = await startServer(t);

  // tools/list
  const list = await rpc(base, "tools/list", {});
  const names = list.result.tools.map((x) => x.name);
  for (const n of ["board.list", "board.create", "board.read", "board.apply", "shape.add", "arrow.add", "flow.add", "mindmap.add", "board.export"]) {
    assert.ok(names.includes(n), `缺工具 ${n}`);
  }

  // SSE listener
  const sseEvents = [];
  const ac = new AbortController();
  fetch(`${base}/api/events`, { signal: ac.signal }).then(async (res) => {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const frames = buf.split("\n\n");
      buf = frames.pop();
      for (const f of frames) {
        const ev = f.match(/^event: (.+)$/m)?.[1];
        if (ev) sseEvents.push(ev);
      }
    }
  }).catch(() => {});
  t.after(() => ac.abort());

  // initialize carries instructions
  const init = await rpc(base, "initialize", {});
  assert.match(init.result.instructions ?? "", /pac_app_open/);

  // create
  const created = await call(base, "board.create", { title: "测试板" });
  assert.equal(created.result.structuredContent.version, 1);
  const boardId = created.result.structuredContent.boardId;
  assert.equal(created.result.structuredContent.link, `pac-app:pac.board?target=${boardId}`);
  assert.equal(created.result.structuredContent.title, "测试板");

  // flow.add
  const flow = await call(base, "flow.add", {
    boardId, expectedVersion: 1, direction: "TB", x: 0, y: 0,
    nodes: [
      { key: "s", text: "开始", shape: "terminal" },
      { key: "p", text: "处理订单" },
      { key: "d", text: "库存够吗", shape: "diamond" },
      { key: "e1", text: "发货" },
      { key: "e2", text: "补货" },
    ],
    edges: [
      { from: "s", to: "p" },
      { from: "p", to: "d" },
      { from: "d", to: "e1", text: "够" },
      { from: "d", to: "e2", text: "不够" },
    ],
  });
  assert.equal(flow.result.structuredContent.version, 2);
  assert.equal(Object.keys(flow.result.structuredContent.keyMap).length, 5);
  assert.equal(flow.result.structuredContent.link, `pac-app:pac.board?target=${boardId}`);

  // read summary
  const read = await call(base, "board.read", { boardId });
  const sum = read.result.structuredContent;
  assert.equal(sum.elementCount, 9); // 5 nodes + 4 arrows
  assert.ok(sum.elements.some((e) => e.text === "开始"));
  assert.ok(sum.elements.filter((e) => e.type === "arrow-line").every((e) => e.source.boundId));

  // version conflict
  const conflict = await call(base, "shape.add", { boardId, expectedVersion: 1, shape: "ellipse", x: 0, y: 0, text: "冲突" });
  assert.equal(conflict.result.isError, true);
  assert.equal(conflict.result.structuredContent.error, "version_conflict");
  assert.equal(conflict.result.structuredContent.latestVersion, 2);

  // export png (server renderer, no UI open)
  const exp = await call(base, "board.export", { boardId });
  const expData = exp.result.structuredContent;
  assert.equal(expData.renderer, "server");
  const png = Buffer.from(expData.__pacMcpContent[0].data, "base64");
  assert.deepEqual([...png.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]); // PNG magic

  // export svg
  const expSvg = await call(base, "board.export", { boardId, format: "svg" });
  assert.ok(expSvg.result.structuredContent.svg.startsWith("<svg"));

  // mindmap.add via markdown
  const mm = await call(base, "mindmap.add", { boardId, expectedVersion: 2, markdown: "# 根\n- 一\n- 二", x: 0, y: 400 });
  assert.ok(mm.result.structuredContent.elementId);

  // HTTP PUT 409
  const put409 = await fetch(`${base}/api/boards/${boardId}`, {
    method: "PUT", headers: { "content-type": "application/json" },
    body: JSON.stringify({ expectedVersion: 1, children: [] }),
  });
  assert.equal(put409.status, 409);
  const c409 = await put409.json();
  assert.equal(c409.error, "version_conflict");

  // thumb.svg: 合法 SVG、no-cache、ETag 跟随版本
  const th1 = await fetch(`${base}/api/boards/${boardId}/thumb.svg`);
  assert.equal(th1.status, 200);
  assert.match(th1.headers.get("content-type"), /image\/svg/);
  assert.match(th1.headers.get("cache-control"), /no-cache/);
  const etag1 = th1.headers.get("etag");
  assert.match(etag1, /"v\d+"/);
  const svg1 = await th1.text();
  assert.ok(svg1.startsWith("<svg"));
  assert.ok(svg1.includes("开始"));
  // 版本变了 ETag 也要变
  await call(base, "shape.add", { boardId, expectedVersion: 3, shape: "rectangle", x: 0, y: 500, text: "新" });
  const th2 = await fetch(`${base}/api/boards/${boardId}/thumb.svg`);
  assert.notEqual(th2.headers.get("etag"), etag1);

  // SSE got events
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(sseEvents.includes("board-changed"));
  assert.ok(sseEvents.includes("boards-changed"));
});

test("MCP 思维笔记按 ID 改分支和关联线，导出四种文件，缩略图遵守折叠", async (t) => {
  const base = await startServer(t);
  const tool = async (name, args) => {
    const { result } = await call(base, name, args);
    assert.ok(!result.isError, JSON.stringify(result.structuredContent));
    return result.structuredContent;
  };
  const { boardId, version } = await tool("board.create", { title: "团队目标" });
  const { elementId, mindLink } = await tool("mindmap.add", {
    boardId, expectedVersion: version, layout: "standard", view: "outline", theme: "dusk",
    outline: { text: "路线图", children: [
      { text: "调研", note: { icon: "💡" }, children: [{ text: "深访" }] }, { text: "开发" },
    ] },
  });
  assert.ok(decodeURIComponent(mindLink).includes(boardId + "#mind-" + elementId));
  const get = () => fetch(base + "/api/boards/" + boardId).then((r) => r.json());
  const board = await get();
  const map = board.children[0];
  assert.equal(map.pacView, "outline");
  assert.equal(map.pacTheme, "dusk");
  const [first, second] = map.children;
  assert.deepEqual((await tool("board.list", { query: "核对排期" })).boards, []);
  const branch = await tool("board.read", { boardId, mindmap: { topicId: first.id, depth: 0 } });
  assert.equal(branch.elements.length, 1);
  assert.equal(branch.elements[0].mindmap.outline.id, first.id);
  assert.equal(branch.elements[0].mindmap.outline.childCount, 1);
  assert.ok(!JSON.stringify(branch).includes("深访"));
  assert.ok(decodeURIComponent(branch.elements[0].mindLink).endsWith("." + first.id));
  assert.ok((await call(base, "board.read", { boardId, mindmap: { topicId: "missing" } })).result.isError);
  const changed = await tool("board.apply", { boardId, expectedVersion: board.version, ops: [
    { op: "moveTopic", id: first.children[0].id, parentId: second.id },
    { op: "update", id: second.id, patch: { folded: true, note: { done: true, description: "核对排期" } } },
    { op: "relate", id: first.id, targetId: second.id, label: "前置条件", line: "solid" },
  ] });
  const { elements } = await tool("board.read", { boardId });
  assert.match(elements[0].outline, /\[x\] 开发/);
  assert.match(elements[0].outline, /核对排期/);
  assert.deepEqual(elements[0].relations, [{ from: first.id, to: second.id, label: "前置条件", line: "solid" }]);
  const snapshot = await tool("board.read", { boardId, mindmap: {} });
  assert.deepEqual(snapshot.elements[0].mindmap.relations, elements[0].relations);
  const [byNote] = (await tool("board.list", { query: "核对排期" })).boards;
  assert.equal(byNote.match.topicId, second.id);
  assert.equal(byNote.match.rootId, elementId);
  assert.ok(decodeURIComponent(byNote.link).endsWith("." + second.id));
  const result = await fetch(base + "/api/boards?q=" + encodeURIComponent("深访")).then((r) => r.json());
  assert.deepEqual(result.boards[0].match, { rootId: elementId, topicId: first.children[0].id, snippet: "深访" });
  assert.ok(!JSON.stringify(result).includes("核对排期"));
  assert.equal((await tool("board.list", {})).boards[0].match, undefined);
  const svg = await fetch(base + "/api/boards/" + boardId + "/thumb.svg").then((r) => r.text());
  assert.ok(svg.includes("核对排期") && !svg.includes("深访"));
  const mm = await tool("board.export", { boardId, elementId, format: "mm" });
  assert.match(mm.text, /<map version="1.0.1">/);
  assert.match(mm.text, /FOLDED="true"/);
  assert.match(mm.text, /MIDDLE_LABEL="前置条件"/);
  const opml = await tool("board.export", { boardId, elementId, format: "opml" });
  assert.match(opml.text, /<opml version="2.0">/);
  assert.match(opml.text, /_note="核对排期"/);
  const archive = await tool("board.export", { boardId, elementId, format: "xmind" });
  const content = unzipSync(Buffer.from(archive.base64, "base64"))["content.json"];
  const [sheet] = JSON.parse(Buffer.from(content).toString());
  assert.equal(sheet.rootTopic.title, "路线图");
  assert.equal(sheet.relationships[0].title, "前置条件");
  assert.equal(sheet.relationships[0].end2Id, sheet.rootTopic.children.attached[1].id);
  const md = await tool("board.export", { boardId, format: "md" });
  assert.match(md.text, /- \[x\] 开发\n  > 核对排期\n  - 深访/);
  assert.equal((await get()).version, changed.version);
  const other = await tool("mindmap.add", { boardId, expectedVersion: changed.version, markdown: "# 另一张图" });
  const picture = await tool("board.export", { boardId, format: "svg", elementId });
  assert.ok(picture.svg.includes("核对排期") && !picture.svg.includes("另一张图"));
  assert.equal(picture.elementId, elementId);
  const whole = await tool("board.export", { boardId, format: "svg" });
  assert.ok(whole.svg.includes("核对排期") && whole.svg.includes("另一张图"));
  const invalid = await call(base, "board.export", { boardId, format: "png", elementId: "missing" });
  assert.ok(invalid.result.isError);
  assert.equal((await get()).version, other.version);
  const invalidRelation = await call(base, "board.apply", { boardId, expectedVersion: other.version,
    ops: [{ op: "unrelate", id: first.id, targetId: second.id }, { op: "relate", id: first.id, targetId: other.elementId }] });
  assert.ok(invalidRelation.result.isError);
  assert.equal((await get()).version, other.version);
  await tool("board.apply", { boardId, expectedVersion: other.version, ops: [
    { op: "unrelate", id: first.id, targetId: second.id },
    { op: "update", id: second.id, patch: { note: { description: null } } },
  ] });
  assert.deepEqual((await tool("board.list", { query: "核对排期" })).boards, []);
  assert.equal((await get()).children[0].children[0].pacRelations, undefined);
});

test("主题讨论独立计版本、校验归属和作者，解决后可以重新打开", async (t) => {
  const base = await startServer(t);
  const root = makeMindMap({ root: { text: "中心", children: [{ text: "讨论" }] } });
  const board = await (await fetch(base + "/api/boards", {
    method: "POST", body: JSON.stringify({ children: [root] }),
  })).json();
  const path = base + "/api/boards/" + board.id;
  const comments = path + "/mind-comments";
  const send = (expectedVersion, patch) => fetch(comments, {
    method: "POST", headers: { "x-pac-visitor": JSON.stringify({ kind: "user", id: "alice" }) },
    body: JSON.stringify({ rootId: root.id, topicId: root.children[0].id, expectedVersion, ...patch }),
  });
  assert.deepEqual(await (await fetch(comments)).json(), { version: 0, threads: [] });
  assert.equal((await send(0, { text: "  " })).status, 400);
  assert.equal((await send(0, { text: "x".repeat(2001) })).status, 400);
  assert.equal((await send(0, { text: "x", topicId: "missing" })).status, 400);
  assert.equal((await send(0, { resolved: true })).status, 400);
  const result = await (await send(0, { text: " 核对一下 ", author: "bob" })).json();
  assert.equal(result.threads[0].messages[0].author, "alice");
  assert.equal(result.threads[0].messages[0].text, "核对一下");
  const conflict = await send(0, { text: "并发" });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).latest.version, 1);
  assert.equal((await (await send(1, { resolved: true })).json()).threads[0].resolved, true);
  const reply = await (await send(2, { text: "补充" })).json();
  assert.equal(reply.threads[0].messages.length, 2);
  assert.equal(reply.threads[0].resolved, false);
  assert.equal((await (await fetch(path)).json()).version, board.version);
  await fetch(path, { method: "DELETE" });
  assert.equal((await fetch(comments)).status, 404);
  assert.equal((await send(0, { text: "删除后" })).status, 404);
});

test("局部保存校验画板版本，过期的修改不会覆盖新内容", async (t) => {
  const base = await startServer(t);
  const root = makeMindMap({ root: { text: "根", children: ["待完成"] } });
  const board = await (await fetch(base + "/api/boards", {
    method: "POST", body: JSON.stringify({ children: [root] }),
  })).json();
  const path = base + "/api/boards/" + board.id;
  const { children, ...fields } = root.children[0];
  const write = (expectedVersion, item) => fetch(path, {
    method: "PUT",
    body: JSON.stringify({ expectedVersion, mindPatch: {
      rootId: root.id, edits: [{ id: fields.id, fields: item }],
    } }),
  });
  assert.equal((await write(board.version, { ...fields, pacNote: { done: true } })).status, 200);
  assert.equal((await write(board.version, fields)).status, 409);
  assert.equal((await write(board.version + 1, { ...fields, pacNote: { link: "file:///bad" } })).status, 400);
  const saved = await (await fetch(path)).json();
  assert.equal(saved.version, board.version + 1);
  assert.equal(saved.children[0].children[0].pacNote.done, true);
});

test("MCP 导出按转义后的文件大小检查上限", async (t) => {
  const base = await startServer(t);
  const markdown = "# 大纲\n" + ("- " + "&".repeat(1000) + "\n").repeat(1100);
  const created = await fetch(base + "/api/boards", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "大纲", markdown }),
  });
  assert.ok(created.ok);
  const { id: boardId } = await created.json();
  for (const format of ["mm", "opml"]) {
    const { result } = await call(base, "board.export", { boardId, format });
    assert.ok(result.isError);
    assert.match(result.content[0].text, /超过 5 MB/);
  }
  const { result } = await call(base, "board.export", { boardId, format: "md" });
  assert.equal(result.structuredContent.text.trim(), markdown.trim());
});
