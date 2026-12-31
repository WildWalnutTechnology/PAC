import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { createArtServer } from "../src/server.js";
import { mediaChoices, parseReply, renderRequest } from "../public/creative.js";
import { slotsFor, tileFor } from "../public/collection.js";
import { performanceTable, reviewInput } from "../public/metrics.js";
import { sourceRows, excerpt } from "../public/sourceText.js";
import { recipes, matchRecipe, skillPrompt } from "../public/recipes.js";
import { planFor, proposalFor, deliveryHints } from "../public/workflow.js";
import { roundFor, nextRound, designMemory } from "../public/rounds.js";
import { ink, tokens, subtitles } from "../public/deliverables.js";
import { validateProject } from "../src/projects.js";

const image = await readFile(new URL("../public/templates/juju.webp", import.meta.url));
const owner = { kind: "user", id: "owner", label: "Owner" };
const agent = { kind: "thread", id: "t1", threadId: "t1", label: "Agent" };
const text = { kind: "text", id: "heading", x: -83, y: 2, w: 128, h: 32, text: "PAC Art", color: "#222222" };
async function fixture(t, root) {
  const dir = root ?? (await mkdtemp(join(tmpdir(), "test-art-")));
  if (!root) t.after(() => rm(dir, { recursive: true, force: true }));
  const { server, hub } = await createArtServer({ dir });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = async () => {
    if (!server.listening) return;
    hub.close();
    server.closeAllConnections();
    const done = once(server, "close");
    server.close();
    await done;
  };
  t.after(stop);
  const base = "http://127.0.0.1:" + server.address().port;
  function request(path, { visitor = owner, method = "GET", data, body, headers, ...init } = {}) {
    return fetch(base + path, {
      method,
      headers: {
        ...(visitor && { "x-pac-visitor": JSON.stringify(visitor) }),
        ...(data && { "content-type": "application/json" }),
        ...(body && { "content-type": "application/octet-stream" }),
        ...headers,
      },
      body: data ? JSON.stringify(data) : body,
      ...init,
    });
  }
  const json = async (...args) => {
    const response = await request(...args);
    const value = await response.json();
    assert.equal(response.status, 200, JSON.stringify(value));
    return value;
  };
  const call = async (name, args = {}, visitor = agent) =>
    (
      await json("/mcp", {
        method: "POST",
        visitor,
        data: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        },
      })
    ).result;
  return { dir, stop, request, json, call };
}
test("art shell, icons, SDK and original templates resolve at the app root", async (t) => {
  const { request, json } = await fixture(t);
  assert.equal((await json("/healthz", { visitor: null })).ok, true);
  const page = await request("/");
  assert.match(page.headers.get("content-security-policy"), /script-src 'self'/);
  assert.match(await page.text(), /app.js/);
  assert.match(await (await request("/sdk/browser.js")).text(), /createPacAppBridge/);
  assert((await json("/icons.json?names=Folder,Sparkle")).Folder.length);
  assert.equal((await request("/templates/juju.webp")).headers.get("content-type"), "image/webp");
  assert.equal((await request("/src/server.js")).status, 404);
});
test("the video editor loads the browser bundle without exposing the package directory", async (t) => {
  const { request } = await fixture(t);
  for (const file of ["mediabunny.min.mjs", "mediabunny.worker.js"]) {
    const response = await request("/video/" + file, { method: "HEAD" });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/javascript");
    assert(Number(response.headers.get("content-length")) > 0);
  }
  for (const file of ["package.json", "mediabunny.node.cjs", "mediabunny.mjs"])
    assert.equal((await request("/video/" + file)).status, 404);
});
test("the PDF reader uses a local module, worker, text fonts and CJK maps", async (t) => {
  const { request } = await fixture(t);
  for (const [file, mime] of [
    ["build/pdf.min.mjs", "text/javascript"],
    ["build/pdf.worker.min.mjs", "text/javascript"],
    ["cmaps/UniGB-UCS2-H.bcmap", "application/octet-stream"],
    ["standard_fonts/LiberationSans-Bold.ttf", "font/ttf"],
    ["standard_fonts/FoxitSymbol.pfb", "application/octet-stream"],
  ]) {
    const response = await request("/pdf/" + file, { method: "HEAD" });
    assert.equal(response.status, 200, file);
    assert.equal(response.headers.get("content-type"), mime);
    assert(Number(response.headers.get("content-length")) > 0);
  }
  for (const file of ["build/pdf.mjs", "legacy/build/pdf.min.mjs", "web/pdf_viewer.css"]) {
    assert.equal((await request("/pdf/" + file)).status, 404);
  }
});
test("the portrait runtime loads its local model and the WebAssembly context stays off the editor", async (t) => {
  const { request } = await fixture(t);
  for (const file of [
    "selfie_segmentation.js",
    "selfie_segmentation.binarypb",
    "selfie_segmentation.tflite",
    "selfie_segmentation_solution_simd_wasm_bin.js",
    "selfie_segmentation_solution_wasm_bin.wasm",
  ]) {
    const res = await request("/portrait/" + file, { method: "HEAD" });
    assert.equal(res.status, 200, file);
    assert(Number(res.headers.get("content-length")) > 0);
  }
  for (const url of ["/", "/portrait.html", "/portrait.js"]) {
    const res = await request(url, { method: "HEAD" });
    assert.equal(
      res.headers.get("content-security-policy").includes("wasm-unsafe-eval"),
      url === "/portrait.html",
    );
  }
  assert.equal((await request("/portrait/selfie_segmentation_landscape.tflite")).status, 404);
});
test("OCR runs from local language packs and worker-only WebAssembly permissions", async (t) => {
  const { request } = await fixture(t);
  const files = [
    "tesseract.esm.min.js",
    "worker.min.js",
    "tesseract-core-relaxedsimd-lstm.wasm.js",
    "tesseract-core-simd-lstm.wasm.js",
    "tesseract-core-lstm.wasm.js",
    "chi_sim.traineddata.gz",
    "eng.traineddata.gz",
  ];
  for (const file of files) {
    const response = await request("/ocr/" + file, { method: "HEAD" });
    assert.equal(response.status, 200, file);
    assert.equal(
      response.headers.get("content-type"),
      file.endsWith(".gz") ? "application/gzip" : "text/javascript",
    );
    assert.equal(
      response.headers.get("content-security-policy").includes("wasm-unsafe-eval"),
      file === "worker.min.js",
    );
    assert(response.headers.get("etag"));
    const cached = await request("/ocr/" + file, {
      headers: { "if-none-match": response.headers.get("etag") },
    });
    assert.equal(cached.status, 304, file);
  }
  assert.equal((await request("/ocr/index.js")).status, 404);
});
test("only the owner has UI data access and trusted ACO visitors may use MCP", async (t) => {
  const { request } = await fixture(t);
  for (const visitor of [null, { kind: "guest", id: "share" }, agent, { kind: "bot", id: "b" }]) {
    assert.equal((await request("/api/projects", { visitor })).status, 403);
    assert.equal((await request("/api/assets", { visitor })).status, 403);
  }
  assert.equal((await request("/mcp", { visitor: null, method: "POST", data: {} })).status, 403);
  assert.equal(
    (
      await request("/api/projects", {
        method: "POST",
        data: {},
        headers: { "sec-fetch-site": "cross-site" },
      })
    ).status,
    403,
  );
  assert.equal((await request("/api/projects", { method: "POST", body: "{}" })).status, 415);
});
test("project edits survive restart, reject a concurrent write, notify subscribers and require the current version to delete", async (t) => {
  const { json, request, stop, dir } = await fixture(t);
  const events = await request("/api/events");
  const reader = events.body.pipeThrough(new TextDecoderStream()).getReader();
  const created = await json("/api/projects", { method: "POST", data: { title: "户外", nodes: [text] } });
  let received = "";
  while (!received.includes(created.id)) received += (await reader.read()).value;
  assert.match(received, /event: ?changed/);
  await reader.cancel();
  const path = "/api/projects/" + created.id;
  assert.equal(created.version, 1);
  const pair = await Promise.all(
    ["设计 A", "设计 B"].map((title) => request(path, { method: "PUT", data: { ...created, title } })),
  );
  assert.deepEqual(pair.map((r) => r.status).sort(), [200, 409]);
  const doc = await json(path);
  assert.equal(doc.version, 2);
  assert.equal(doc.nodes[0].text, "PAC Art");
  assert.equal((await request(path, { method: "DELETE", data: { version: 1 } })).status, 409);
  await stop();
  const restarted = await fixture(t, dir);
  assert.equal((await restarted.json("/api/projects")).projects[0].title, doc.title);
  assert.deepEqual(await restarted.json(path), doc);
  assert.deepEqual(await restarted.json(path, { method: "DELETE", data: { version: 2 } }), { removed: true });
  assert.equal((await restarted.request(path)).status, 404);
});
test("assets deduplicate by content, reject unknown formats and support seeking in videos", async (t) => {
  const { request, json } = await fixture(t);
  const put = (body) => json("/api/assets", { method: "POST", body });
  const file = await put(image);
  assert.deepEqual(await put(image), file);
  assert.equal(file.type, "image/webp");
  assert.equal((await request("/api/assets", { method: "POST", body: "not an image" })).status, 415);
  const movie = Buffer.concat([Buffer.from([0, 0, 0, 32]), Buffer.from("ftypisom00000000")]);
  const id = (await put(movie)).id;
  assert.match(id, /\.mp4$/);
  assert.equal((await json("/api/assets")).assets.length, 2);
  const mov = await put(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypqt  00000000")]));
  assert.match(mov.id, /\.mov$/);
  assert.equal(mov.type, "video/quicktime");
  const quickTime = await request("/api/assets/" + mov.id, { headers: { range: "bytes=4-11" } });
  assert.equal(quickTime.status, 206);
  assert.equal(await quickTime.text(), "ftypqt  ");
  for (const [range, bytes] of [
    ["bytes=1-6", movie.subarray(1, 7)],
    ["bytes=-9", movie.subarray(-9)],
    ["bytes=12-", movie.subarray(12)],
  ]) {
    const res = await request("/api/assets/" + id, { headers: { range } });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes);
  }
  for (const range of ["bytes=100-", "bytes=-", "bytes=9-3", "bytes=0-8,10-12"]) {
    assert.equal((await request("/api/assets/" + id, { headers: { range } })).status, 416);
  }
});
test("MCP action metadata and read-modify-write protocol preserve owner messages", async (t) => {
  const { json, call } = await fixture(t);
  const response = await json("/mcp", {
    method: "POST",
    visitor: agent,
    data: { jsonrpc: "2.0", method: "tools/list", id: 1 },
  });
  const tools = response.result.tools;
  assert.deepEqual(
    tools.map((item) => item.name),
    ["projects.list", "project.read", "project.create", "project.edit", "place_image"],
  );
  assert.equal(tools[3]._meta["pac/action"].version, "required");
  const { id, version } = (await call("project.create", { title: "春季" })).structuredContent;
  assert.equal(version, 1);
  assert.equal((await call("projects.list")).structuredContent.projects[0].id, id);
  const doc = await json("/api/projects/" + id);
  const messages = [{ id: "note", role: "user", text: "for the owner" }];
  await json("/api/projects/" + id, { method: "PUT", data: { ...doc, messages } });
  const noVersion = await call("project.edit", { id, upsert: [text] });
  assert.equal(noVersion.isError, true);
  const stale = await call("project.edit", { id, expectedVersion: 1, upsert: [text] });
  assert.equal(stale.isError, true);
  const edit = await call("project.edit", { id, expectedVersion: 2, upsert: [text] });
  assert.equal(edit.structuredContent.version, 3);
  const inserted = await call("place_image", { id, expectedVersion: 3, base64: image.toString("base64") });
  assert.match(inserted.structuredContent.asset, /\.webp$/);
  const view = (await call("project.read", { id })).structuredContent;
  assert.equal(view.nodes.length, 2);
  assert(!("messages" in view));
  assert.equal(
    (await call("project.edit", { id, expectedVersion: 4, remove: ["heading"] })).structuredContent.version,
    5,
  );
  assert.deepEqual((await json("/api/projects/" + id)).messages, messages);
});
test("personal skills and brand guides are versioned and restricted to the owner", async (t) => {
  const { json, request, stop, dir } = await fixture(t);
  const path = "/api/library";
  const guide = {
    type: "brand",
    title: "Mori",
    prompt: "Use recycled paper",
    palette: ["#aabbcc", "#ddffaa"],
  };
  const item = await json(path, { method: "POST", data: guide });
  const skill = await json(path, {
    method: "POST",
    data: { type: "skill", title: "包装", prompt: "包装设计", kind: "image" },
  });
  assert.equal(item.version, 1);
  assert.equal((await request(path, { visitor: agent })).status, 403);
  assert.equal(
    (await request(path, { method: "POST", data: { ...guide, palette: ["invalid"] } })).status,
    400,
  );
  const url = path + "/" + item.id;
  const updated = await json(url, { method: "PUT", data: { ...item, title: "Mori Tea" } });
  assert.equal(updated.version, 2);
  assert.equal((await request(url, { method: "DELETE", data: { version: 1 } })).status, 409);
  await json(path + "/" + skill.id, { method: "DELETE", data: { version: 1 } });
  await stop();
  const restored = await fixture(t, dir);
  const cards = (await restored.json(path)).items;
  assert.equal(cards.length, 1);
  assert.equal(cards[0].title, "Mori Tea");
  assert.deepEqual(cards[0].palette, guide.palette);
});
test("invalid geometry and task references cannot be persisted", () => {
  for (const nodes of [
    [text, text],
    [{ ...text, color: "red" }],
    [{ ...text, kind: "path", points: [[1, 1]] }],
    [{ ...text, kind: "image", asset: "https://example.test/image.png" }],
    [{ ...text, x: Infinity }],
  ]) {
    assert.throws(() => validateProject({ title: "project", nodes }));
  }
  assert.throws(() =>
    validateProject({
      title: "A",
      nodes: [],
      messages: [
        {
          id: "reply",
          role: "assistant",
          text: "",
          job: { kind: "image", prompt: "A", state: "pending", id: "invalid" },
        },
      ],
    }),
  );
});
test("agent suggestions are data, and media requests use only enabled capabilities", () => {
  const reply = parseReply(
    "概念\nIMAGE|4:3|日落\nVIDEO|16:9|下雨\nLAYOUT|" + JSON.stringify([text].map((n) => ({ ...n, x: 0 }))),
  );
  assert.equal(reply.text, "概念");
  assert.deepEqual(
    reply.actions.map((a) => a.kind),
    ["image", "video", "layout"],
  );
  assert(!("id" in reply.actions[2].nodes[0]));
  assert.equal(parseReply('LAYOUT|[{"kind":"script"}]').actions.length, 0);
  assert.deepEqual(parseReply('EDIT|[{"layer":2,"text":"New title","fontSize":72}]').actions, [
    { kind: "edit", edits: [{ layer: 2, changes: { text: "New title", fontSize: 72 } }] },
  ]);
  for (const change of [
    { layer: 1, id: "other" },
    { layer: 1, asset: "replace" },
    { layer: 9, text: "out of range" },
    { layer: 1, w: 0 },
  ])
    assert.equal(parseReply("EDIT|" + JSON.stringify([change])).actions.length, 0);
  const caps = {
    revision: "v",
    image: { order: ["codex"], installed: { codex: true, antigravity: false } },
    video: {
      modes: ["text-to-video", "image-to-video"],
      ratios: ["16:9"],
      durations: [5, 10],
      resolutions: ["720p"],
    },
  };
  assert.equal(mediaChoices("image", caps, "", 0).allowed, true);
  assert.throws(() => renderRequest({ kind: "image", prompt: "test" }, caps, ["data"]));
  assert.throws(() => renderRequest({ kind: "image", prompt: "test", tool: "antigravity" }, caps, []));
  assert.deepEqual(
    renderRequest({ kind: "video", prompt: "test", ratio: "16:9", duration: "5", resolution: "720p" }, caps, [
      "ref",
    ]),
    { revision: "v", kind: "video", prompt: "test", duration: 5, resolution: "720p", references: ["ref"] },
  );
  assert.throws(() => renderRequest({ kind: "video", prompt: "test" }, caps, ["frame", "frame2"]));
});

test("every design skill has usable templates and a brief for the selected Agent", async () => {
  assert.equal(new Set(recipes.map((skill) => skill.id)).size, recipes.length);
  const sheets = new Set();
  for (const skill of recipes) {
    assert.equal(skill.labels.length, 5);
    assert.equal(matchRecipe(skill.title)?.id, skill.id);
    sheets.add(tileFor(skill.cover).file);
    assert.throws(() => skillPrompt(skill, 0, " ", ""));
    assert.throws(() => skillPrompt(skill, 0, "x".repeat(4000), ""));
    for (const [i, variant] of skill.variants.entries()) {
      const brief = skillPrompt(skill, i, "用户提供的品牌信息", "保留原始文案");
      assert(brief.includes(variant.guide) && brief.includes("保留原始文案"));
      const { file, size, column, row } = tileFor(variant.image);
      assert(column >= 0 && column < size && row >= 0 && row < size);
      assert(slotsFor(skill, i).every((s) => s.name && s.max <= 9));
      sheets.add(file);
    }
  }
  for (const file of sheets)
    assert((await readFile(new URL("../public/templates/" + file + ".webp", import.meta.url))).length);
  for (const [text, id] of [
    ["请给茶包装做配色方案", "palette"],
    ["手机应用视觉方向", "app-direction"],
    ["店铺圣诞节礼盒横幅", "xmas-banner"],
    ["我要一个淘宝商品首图", "taobao-main"],
    ["剪辑两段直播精彩片段", "highlights"],
    ["来一个 Logo", "identity"],
    ["照片转几何 Logo", "geometric"],
    ["山野咖啡开业物料", "launch"],
    ["让 Logo 动起来", "logo-motion"],
    ["先写视频分镜", "storyboard"],
    ["海报动起来", "motion"],
  ]) {
    assert.equal(matchRecipe(text)?.id, id, text);
  }
  const draft = { prompt: "设计一个 Logo", refs: [], skill: { id: "storyboard" } };
  assert.equal(planFor(draft, [], "chat").id, "storyboard");
});

test("a template expands only for the agent and follow-ups stay editable", () => {
  const draft = { prompt: "请只给一版", refs: [], skill: { id: "identity", variant: 0 } };
  const plan = planFor(draft, [], "a");
  assert.equal(draft.prompt, "请只给一版");
  assert.equal(plan.context.template, "餐饮服务");
  assert.match(plan.prompt, /食材形态/);
  assert.equal(planFor(draft, [], "a").prompt, plan.prompt);
  assert.deepEqual(deliveryHints({ text: "完成", job: { recipe: "identity" } }), []);
  assert.deepEqual(deliveryHints({ text: "IMAGE|3:4|logo\nNEXT|换成蓝色" }), ["换成蓝色"]);
  assert.match(deliveryHints({ text: "IMAGE|3:4|logo", job: { recipe: "identity" } })[0], /门头/);
  const d = { prompt: "保留原版", refs: [], ignoreRef: true };
  planFor(
    d,
    [
      {
        role: "assistant",
        conversation: "a",
        job: { kind: "image", state: "completed" },
        result: "original",
      },
    ],
    "a",
  );
  assert.deepEqual(d.refs, []);
});

test("questions override tool suggestions and accept only bounded strings", () => {
  const question = 'QUESTION|{"text":"用途？","multi":true,"options":["海报","店招","店招",123,{"a":1}]}';
  const result = parseReply(
    ["请确认需求", "TITLE|开业设计", question, "IMAGE|1:1|must not run", "NEXT|马上生成"].join("\n"),
  );
  assert.equal(result.title, "开业设计");
  assert.equal(result.text, "请确认需求");
  assert.equal(result.actions.length, 0);
  assert.equal(result.next.length, 0);
  assert.deepEqual(result.questions[0].options, ["海报", "店招"]);
  assert.equal(result.questions[0].multi, true);
  assert.equal(parseReply((question + "\n").repeat(7)).questions.length, 4);
  assert.equal(parseReply('QUESTION|{"text":"错误"}\nVIDEO|16:9|skip').actions.length, 0);
  assert.equal(parseReply("QUESTION|not-json\nIMAGE|1:1|skip").actions.length, 0);
});

test("a set only reuses confirmed outputs in this conversation and supports a manual override", () => {
  const message = {
    id: "one",
    text: "两张\nIMAGE|1:1|标志\nLABEL|1|品牌标志\nIMAGE|4:3|海报\nREFERENCE|1",
    refs: [],
    conversation: "a",
  };
  const caps = {
    image: { order: ["router"], router: { id: "r1", maxReferences: 1, prices: {}, ratios: ["4:3"] } },
  };
  const other = {
    conversation: "b",
    result: "other",
    job: { source: "one", kind: "image", index: 0, state: "completed" },
  };
  const done = { ...other, conversation: "a", result: "new" };
  assert.equal(parseReply(message.text).actions[0].label, "品牌标志");
  assert.equal(proposalFor(message, 1, [other], caps).wait, true);
  assert.equal(proposalFor(message, 1, [{ ...done, result: null }], caps).allowed, false);
  const active = proposalFor(message, 1, [other, done], caps);
  assert.equal(active.allowed, true);
  assert.deepEqual(active.draft.refs, ["new"]);
  assert.equal(active.model, "r1");
  assert.equal(proposalFor({ ...message, refs: ["ref"] }, 1, [done], caps).allowed, false);
  assert.deepEqual(proposalFor({ ...message, shared: false }, 1, [done], caps).draft.refs, []);
  const history = [
    { ...done, role: "assistant" },
    { ...other, role: "assistant" },
  ];
  for (const [chat, expected] of [
    ["a", ["new"]],
    ["c", []],
  ]) {
    const d = { prompt: "只把红色换成绿色，保留原版", refs: [] };
    planFor(d, history, chat);
    assert.deepEqual(d.refs, expected);
  }
  const explicit = { prompt: "保留原版", refs: ["mine"] };
  planFor(explicit, history, "a");
  assert.deepEqual(explicit.refs, ["mine"]);
});

test("ten brief images are allowed, but the renderer still has its own per-job limits", () => {
  const refs = Array.from({ length: 10 }, (_, i) => String(i).repeat(64) + ".jpg");
  const job = { kind: "chat", state: "completed", prompt: "test", startedAt: 0, endedAt: 200 };
  const validate = (images, patch = {}) =>
    validateProject({
      title: "t",
      nodes: [],
      messages: [{ id: "m", role: "assistant", text: "answer", job: { ...job, ...patch }, refs: images }],
    });
  assert.doesNotThrow(() => validate(refs));
  assert.throws(() => validate([...refs, refs[0]]));
  assert.throws(() => validate(refs, { kind: "image" }));
  assert.throws(() => validate(refs.slice(0, 3), { kind: "video" }));
  assert.throws(() => validate([], { startedAt: Infinity }));
  assert.throws(() => validate([], { source: "a", index: 9 }));
  assert.throws(() => validate([], { variant: 1 }));
  assert.throws(() => validate([], { recipe: "identity", variant: -1 }));
  assert.doesNotThrow(() => validate([], { recipe: "identity", variant: 0 }));
});

test("catalog separates the curated set, searches alternate titles and handles channel overlap", () => {
  assert.equal(recipes.filter((s) => s.curated).length, 66);
  assert(recipes.length >= 133);
  assert(recipes.reduce((n, r) => n + r.variants.length, 0) >= 363);
  for (const [label, skill] of [
    ["圣诞节通讯", "xmas-email"],
    ["品牌识别", "identity"],
    ["新年品牌宣传片", "ny-film"],
    ["圣诞摄影工作室", "xmas-portrait"],
    ["角色设定表设计", "portrait-sheet"],
    ["中式移动端UI设计", "mobile-ui"],
    ["我想做一个品牌VI视觉设计系统", "vi"],
    ["黑色星期五情绪板", "bf-mood"],
    ["3D 产品展示", "product-3d"],
    ["给茶室做一个点餐系统的原型", "ordering"],
    ["Meta 广告创意", "meta"],
    ["直播精彩片段剪辑", "highlights"],
    ["请做 UGC 广告导演", "ugc"],
    ["产品电视广告", "commercial"],
    ["风格化主体，提供主体风格化模板", "style-subject"],
  ])
    assert.equal(matchRecipe(label)?.id, skill, label);
  assert(matchRecipe("产品广告").channels.includes("社交媒体"));
  assert.equal(
    planFor({ refs: [], prompt: "做一个餐厅点餐系统的可点击 HTML 原型" }, [], "a").stage,
    "prototype",
  );
});

test("only a confirmed board steers validation and decisions survive many receipts", () => {
  const row = {
    id: "options",
    role: "assistant",
    refs: ["example"],
    text: [
      "IMAGE|16:9|day",
      "LABEL|1|白天",
      "OPTION|1|自然光",
      "IMAGE|16:9|night",
      "LABEL|2|夜间",
      "OPTION|2|*减少眩光",
      "REFERENCE|1",
    ].join("\n"),
    job: {
      kind: "chat",
      recipe: "app-direction",
      stage: "directions",
      prompt: "原始界面要求",
      state: "completed",
    },
  };
  const render = {
    role: "assistant",
    result: "selected",
    job: { kind: "image", index: 1, source: row.id, state: "completed" },
  };
  const parsed = parseReply(row.text);
  assert.equal(parsed.shared, false);
  assert.equal(parsed.actions[1].choice.recommended, true);
  const round = roundFor([row, render]);
  assert.equal(round.type, "choose");
  const validated = nextRound(round, new Set([1]));
  assert.deepEqual(validated.refs, ["selected"]);
  assert.equal(validated.stage, "validate");
  assert.equal(validated.skill.id, "app-pages");
  assert.match(validated.guide, /夜间.*night/);
  assert.equal(nextRound(round, new Set([1]), true).stage, "continue");
  assert.equal(roundFor([row, { ...render, job: { ...render.job, state: "pending" } }]), undefined);
  const continuation = { ...row, job: { ...row.job, ...validated, recipe: "app-pages", prompt: "选第二张" } };
  const approved = { ...row, text: "采用夜间方案", job: { ...row.job, stage: "lock" } };
  const memory = designMemory([row, continuation, approved, ...Array(16).fill(render)], "prototype");
  assert.equal(memory.brief, "原始界面要求");
  assert.equal(memory.approved, "采用夜间方案");
  assert.match(memory.direction, /夜间/);
  assert.equal(designMemory([row, continuation], "create"), undefined);
  assert.equal(roundFor([approved]).type, "extend");
  const handoff = { ...approved, job: { ...approved.job, stage: "handoff" } };
  const offer = roundFor([handoff]);
  assert(offer.multi);
  assert.equal(nextRound(offer, new Set([0, 2])).stage, "prototype");
});

test("color, shot and page data are bounded and never execute model markup", () => {
  const colors = [
    ["#18574f", "主色", "标题", 8],
    ["#FFFFAE", "纸白", "背景", 2],
  ];
  const palette = "PALETTE|" + JSON.stringify({ colors, title: "手册", ratio: "4:5", layout: "weighted" });
  const msg = parseReply(palette);
  assert.equal(msg.palette.colors[0].hex, "#18574F");
  assert.equal(ink("#18574f"), "#ffffff");
  assert.equal(ink("#FFFFAE"), "#000000");
  assert.match(tokens(msg.palette), /--color-01: #18574F/);
  for (const invalid of [[colors[0], colors[0]], [["url(x)"], colors[0]], [], Array(11).fill(colors[0])]) {
    assert(!parseReply("PALETTE|" + JSON.stringify({ colors: invalid })).palette);
  }
  const valid = { title: "页面", items: ["正文"], links: [["下一页", 2]] };
  const pages = (other) =>
    "SCREENSET|" + JSON.stringify({ pages: [valid, { ...valid, links: [["返回", other]] }] });
  assert.equal(parseReply(pages(1)).prototype.pages[1].links[0].to, 1);
  for (const n of [0, -1, 1.2, "1", "http://example.org", 3, null]) assert(!parseReply(pages(n)).prototype);
  const sequence = [
    'SHOT|[0,1.25,"开场","介绍"]',
    'SHOT|[1,2,"重叠"]',
    'SHOT|[1.25,2.1,"镜头二","落版"]',
    'SHOT|[5,4,"倒序"]',
    'SHOT|[5,30000,"过长"]',
    'MOTION|{"form":"unsupported","ratio":"-1:0","surface":"invalid"}',
  ].join("\n");
  const clip = parseReply(sequence);
  assert.equal(clip.shots.length, 2);
  assert.match(subtitles(clip.shots), /00:00:01,250 --> 00:00:02,100\n落版/);
  assert.equal(clip.motion.ratio, "16:9");
  assert.equal(clip.motion.form, "box");
  for (const prefix of ["DISCOVER|海报", 'QUESTION|{"text":"比例","options":["1:1","4:5"]}']) {
    const waiting = parseReply([prefix, sequence, pages(1), palette, "IMAGE|1:1|wait"].join("\n"));
    assert(
      !waiting.shots.length &&
        !waiting.prototype &&
        !waiting.palette &&
        !waiting.motion &&
        !waiting.actions.length,
    );
  }
});

test("a video reference is not an image, an end frame is not a start, and a logo is not an end", () => {
  const caps = { video: { modes: ["text-to-video", "image-to-video", "first-last-frame"], model: "video" } };
  const proposal = (refs, job) =>
    proposalFor({ id: "x", text: "VIDEO|16:9|test", refs, job: { recipe: "motion", ...job } }, 0, [], caps);
  assert.deepEqual(proposal(["clip.webm", "frame.png"], {}).draft.refs, ["frame.png"]);
  assert(!proposal(["end.png"], { endOnly: true }).allowed);
  assert.deepEqual(proposal(["a.png", "logo.png"], { roles: ["image", "image"] }).draft.refs, ["a.png"]);
  assert.deepEqual(proposal(["a.png", "b.png"], { roles: ["start", "end"] }).draft.refs, ["a.png", "b.png"]);
  const first = {
    id: "first",
    role: "assistant",
    conversation: "a",
    refs: ["b.png"],
    job: { kind: "chat", recipe: "motion", state: "completed", roles: ["end"] },
  };
  const d = { answerTo: "first", refs: [], prompt: "保留原版，其余不变" };
  const plan = planFor(d, [first], "a");
  assert.deepEqual(d.skill.roles, ["end"]);
  assert.match(plan.context.referenceRoles[0], /定格/);
  const other = { answerTo: "first", refs: [], prompt: "保持原版" };
  planFor(other, [first], "b");
  assert(!other.skill);
  assert.deepEqual(other.refs, []);
});

test("Skill Creator drafts stay inert, bounded and separate from questions and renders", () => {
  const entry = {
    title: "纸窗展签",
    prompt: "设计一份展签",
    kind: "video",
    example: "版面参考",
    url: "unused",
  };
  const spec = (data) => "SKILLFILE|" + JSON.stringify(data);
  const parsed = parseReply([spec(entry), "IMAGE|1:1|unexpected", "NEXT|unexpected"].join("\n"));
  assert.deepEqual(parsed.skillDraft, {
    title: entry.title,
    prompt: entry.prompt,
    kind: "chat",
    description: "",
    example: "版面参考",
  });
  assert.deepEqual(parsed.actions, []);
  assert.deepEqual(parsed.next, []);
  const boundary = "设".repeat(3500);
  assert.equal(parseReply(spec({ ...entry, prompt: boundary })).skillDraft.prompt.length, 3500);
  for (const item of [
    null,
    {},
    { ...entry, prompt: [] },
    { ...entry, title: " " },
    { ...entry, prompt: "\0" },
    { ...entry, prompt: boundary + "计" },
  ])
    assert(!parseReply(spec(item)).skillDraft);
  for (const pending of ['QUESTION|{"text":"用途","options":["海报","展签"]}', "DISCOVER|参考"]) {
    assert(!parseReply([spec(entry), pending].join("\n")).skillDraft);
  }
  const row = {
    role: "assistant",
    text: spec(entry),
    job: {
      kind: "chat",
      state: "completed",
      stage: "create",
      recipe: "skill-creator",
      prompt: "创建文字技能",
    },
  };
  assert.equal(designMemory([row], "continue").draft, entry.prompt);
});

test("a selected excerpt retains column names, escaped cells and full subtitle timestamps", () => {
  const table = sourceRows('\ufeff标题,点击\r\n"一,二",2\r\n"多行\n""标题""",4', ".csv", "data");
  assert.equal(excerpt(table, 2, 2), '标题\t点击\n多行 "标题"\t4');
  assert.throws(() => sourceRows("A,B\n1,2,3", ".csv", "data"));
  assert.throws(() => sourceRows('A,B\n1,"2', ".csv", "data"));
  assert.throws(() => sourceRows("A,B\n1,2", ".csv", "subtitles"));
  assert.throws(() => excerpt(table, 0, 1));
  const cues = sourceRows(
    "WEBVTT\n\n00:01.500 --> 00:02.650\nHello\nworld!\n\n00:03.400 --> 00:05.000\nOK",
    ".vtt",
    "subtitles",
  );
  assert.equal(excerpt(cues, 1, 1), "00:01.500 --> 00:02.650 Hello world!");
  assert.throws(() => sourceRows("no timestamp", ".srt", "subtitles"));
  assert.throws(() => excerpt({ ...cues, items: Array(25).fill("text") }, 1, 25));
  assert.equal(matchRecipe("全球AIGC视频制作研究").id, "film-study");
  assert.equal(matchRecipe("全球调研、国际对标").id, "benchmark");
  assert.equal(matchRecipe("全球调研").id, "global-study");
  assert.equal(matchRecipe("视频").id, "footage-log");
  assert.equal(matchRecipe("视频翻译与配音").id, "localize");
  for (const skill of ["director", "review", "grid-four", "wayfinding"])
    assert(recipes.find((r) => r.id === skill).channels.includes("视频创作"));
});

test("ad metrics use sums, reject ambiguous totals and never reuse another conversation's sheet", () => {
  const csv = "素材,曝光,点击,订单,花费(元)\nA,100,10,2,40\nA,300,12,1,50\nB,0,0,0,0";
  const m = performanceTable(csv);
  assert.equal(m.total.ctr, 22 / 400);
  assert.equal(m.total.cvr, 3 / 22);
  assert.equal(m.total.cpa, 30);
  assert.equal(m.rows[1].cpa, null);
  assert.equal(m.rows[1].ctr, null);
  for (const v of [
    csv.replace("元", "USD").replace("40", "¥40"),
    csv.replace("A,300", "合计,300"),
    csv.replace("12,1", "12,"),
    csv.replace("曝光", "点击"),
    csv.replace("40", "-40"),
    csv.replace("100", "=20+80"),
  ])
    assert.equal(performanceTable(v), undefined);
  const first = { conversation: "a", job: { kind: "chat", recipe: "review", stage: "create", prompt: csv } };
  const next = {
    conversation: "b",
    job: { kind: "chat", recipe: "review", stage: "continue", prompt: "两者都要" },
  };
  assert.equal(reviewInput([first, next], next), undefined);
  next.conversation = "a";
  assert.equal(reviewInput([first, next], next).count, 3);
  next.job.prompt = "素材\t曝光\t点击\nA\t\t20";
  assert.equal(reviewInput([first, next], next), undefined);
  next.job.prompt = "重来";
  next.job.stage = "create";
  assert.equal(reviewInput([first, next], next), undefined);
});

test("the ad dashboard groups days, ignores invalid dates and records a single experiment", () => {
  const prompt =
    "日期,素材,曝光,点击,订单,花费(元)\n2026-12-02,A,200,6,3,40\n2026-12-01,B,200,20,1,50\n2026-12-02,A,100,3,0,20";
  const m = performanceTable(prompt);
  assert.equal(m.days.length, 2);
  assert.equal(m.days[0].date, "2026-12-01");
  assert.equal(m.days[0].rows.length, 1);
  assert.equal(m.days[1].rows[0].cvr, 3 / 9);
  assert.equal(m.days[1].rows[0].ordersPerThousand, 50);
  assert.equal(performanceTable(prompt.replace("12-01", "02-30")).days, undefined);
  assert.equal(performanceTable(prompt.replace("12-01", "12-02")).days, undefined);
  assert.equal(performanceTable(prompt.replace("1,50", "1,0")).rows[1].ordersPerThousand, null);
  const source = {
    id: "review-1",
    role: "assistant",
    text: "已核对数据",
    job: { kind: "chat", state: "completed", recipe: "review", stage: "create", prompt },
  };
  const round = roundFor([source]);
  assert.equal(round.type, "experiment");
  assert.match(round.options[0], /「B」/);
  for (const skip of [false, true]) {
    const d = nextRound(round, new Set([0]), skip);
    assert.equal(d.stage, "lock");
    assert.deepEqual(d.refs, []);
    const plan = planFor({ ...d, prompt: skip ? "跳过" : round.options[0] }, [source], "default");
    assert.equal(plan.context.metrics.count, 3);
    assert.equal(plan.context.metrics.days, undefined);
    assert.doesNotMatch(plan.context.step, /视觉/);
    assert.equal(roundFor([source, { ...source, job: { ...source.job, stage: d.stage } }]), undefined);
  }
});

test("closed shapes retain a bounded, colored inside stroke and cannot be made invisible accidentally", () => {
  const layer = {
    id: "panel",
    kind: "rect",
    x: 100,
    y: -50,
    w: 180,
    h: 320,
    color: "#2288cc",
    stroke: 9,
    strokeColor: "#6633ff",
    noFill: true,
  };
  const valid = (patch) => validateProject({ title: "drawing", nodes: [{ ...layer, ...patch }] });
  for (const kind of ["rect", "ellipse", "frame"]) assert.doesNotThrow(() => valid({ kind }));
  for (const patch of [
    { stroke: 0 },
    { stroke: 151 },
    { strokeColor: undefined },
    { strokeColor: '#000"/ >' },
    { noFill: 1 },
    { kind: "line" },
  ])
    assert.throws(() => valid(patch), /图层样式/);
});

test("auto width only applies to point text and wraps complete graphemes in every export format", async () => {
  const node = { id: "heading", kind: "text", x: 20, y: 40, w: 180, h: 100, text: "展示", autoWidth: true };
  const validate = (patch) => validateProject({ title: "text", nodes: [{ ...node, ...patch }] });
  assert.doesNotThrow(() => validate({}));
  assert.doesNotThrow(() => validate({ autoWidth: undefined }));
  assert.throws(() => validate({ kind: "rect" }), /文本框宽度/);
  assert.throws(() => validate({ autoWidth: 1 }), /文本框宽度/);
  const { paragraphRows, applyLayerChanges } = await import("../public/textLayout.js");
  let calls = 0;
  const ctx = {
    measureText(s) {
      calls++;
      return { width: [...s].length };
    },
  };
  assert.deepEqual(paragraphRows(ctx, "", 5), [""]);
  assert.deepEqual(paragraphRows(ctx, "祝👩‍💻福a\u0301", 1), ["祝", "👩‍💻", "福", "a\u0301"]);
  assert.deepEqual(paragraphRows(ctx, "ABCDEFGHI", 4), ["ABCD", "EFGH", "I"]);
  calls = 0;
  assert.equal(paragraphRows(ctx, "x".repeat(8000), 512).length, 16);
  assert.ok(calls < 400);
  applyLayerChanges(node, { w: 180 });
  assert.equal(node.autoWidth, true);
  applyLayerChanges(node, { w: 100 });
  assert.equal(node.autoWidth, undefined);
});

test("work snapshots check author, source version, access, remix, revocation and exposed fields", async (t) => {
  const { request, json } = await fixture(t);
  const user = { kind: "user", id: "other", label: "Reader" };
  const { id: asset } = await json("/api/assets", { method: "POST", body: image });
  const source = await json("/api/projects", {
    method: "POST",
    data: { title: "private source", nodes: [text] },
  });
  const data = {
    project: source.id,
    page: source.pageId,
    version: 0,
    sourceVersion: source.version,
    title: "Portfolio",
    description: "Approved",
    highlights: [{ asset, w: 300, h: 240, prompt: "private" }],
    cover: 0,
    visibility: "private",
    remix: false,
  };
  const submit = (values) => request("/api/works", { method: "POST", data: { ...data, ...values } });
  for (const values of [
    { visibility: "public" },
    { highlights: [] },
    { highlights: [{ asset: "b".repeat(64) + ".png", w: 1, h: 1 }] },
    { cover: 2 },
    { title: "A".repeat(21) },
    { description: "T".repeat(51) },
    { remix: "no" },
  ])
    assert.equal((await submit(values)).status, 400);
  assert.equal((await submit({ sourceVersion: 0 })).status, 409);
  const first = await json("/api/works", { method: "POST", data });
  const url = "/api/works/" + first.id;
  assert.equal((await request(url, { visitor: user })).status, 404);
  assert.equal((await request(url, { visitor: agent })).status, 403);
  assert.deepEqual((await json("/api/works", { visitor: user })).works, []);
  const change = { ...data, visibility: "workspace", version: first.version };
  const second = await json(url, { method: "PUT", data: change });
  const published = await json(url, { visitor: user });
  assert.equal(published.mine, false);
  assert.equal(published.project, undefined);
  assert(!JSON.stringify(published).includes("private"));
  assert.equal((await request(url, { method: "PUT", visitor: user, data: change })).status, 404);
  assert.equal((await request(url, { method: "PUT", data: change })).status, 409);
  const remix = (version) => request(url + "/remix", { method: "POST", visitor: user, data: { version } });
  assert.equal((await remix(second.version)).status, 403);
  const third = await json(url, { method: "PUT", data: { ...change, version: second.version, remix: true } });
  assert.equal((await remix(second.version)).status, 409);
  const copy = await (await remix(third.version)).json();
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.nodes[0].asset, asset);
  assert.equal(copy.messages.length, 0);
  assert(!JSON.stringify(copy).includes("private"));
  assert.equal(
    (await request(url, { method: "DELETE", visitor: user, data: { version: third.version } })).status,
    404,
  );
  assert.equal((await request(url, { method: "DELETE", data: { version: second.version } })).status, 409);
  await json(url, { method: "DELETE", data: { version: third.version } });
  assert.equal((await request(url)).status, 404);
  assert.equal((await json("/api/projects/" + source.id)).version, source.version);
});
