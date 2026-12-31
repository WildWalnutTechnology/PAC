// 第三批飞书文档功能：网页链接卡片 / 订阅号文章卡片、剪存、版本管理、词典解析、linkCard markdown 往返。
// 不访问外网：网页用本机临时 HTTP 服务提供，服务端用 PAC_DOCS_ALLOW_PRIVATE_FETCH=1 放开本机地址。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";
import { readCard, extractArticle, fetchPage } from "../src/server/web.js";
import { parseEnglish, parseWiki, parseBaike } from "../src/server/dict.js";
import { uploadImageAsset } from "../src/server/mcp.js";
import { readFile, mkdir } from "node:fs/promises";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir, site, siteBase;

const A = { kind: "user", id: "alice", label: "Alice" };
const call = async (path, { method = "GET", body } = {}) => {
  const res = await fetch(`${base}/${path}`, {
    method,
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
};
const ok = async (path, opts) => {
  const r = await call(path, opts);
  assert.ok(r.status < 300, `${path} → ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
};

const ARTICLE = `<!doctype html><html><head><meta charset="utf-8"><title>备用标题</title>
<meta property="og:title" content="如何写好周报 &amp; 总结">
<meta property="og:description" content="三个要点">
<meta property="og:image" content="/cover.png">
<meta property="og:site_name" content="效率笔记">
<link rel="icon" href="/fav.ico">
<script>alert(1)</script><style>p{color:red}</style></head>
<body><nav>首页 | 关于</nav>
<article><h1>如何写好周报</h1><p>第一点：<strong>先写结论</strong>，<a href="/more">详见</a>。</p>
<img data-src="/pic.png" src="data:image/gif;base64,R0lGOD"><ul><li>数据</li><li>风险</li></ul>
<form><input name="x"></form></article><footer>版权所有</footer></body></html>`;

before(async () => {
  site = http.createServer((req, res) => {
    if (req.url === "/a") return res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(ARTICLE);
    if (req.url === "/hop") return res.writeHead(302, { location: "/a" }).end();
    if (req.url === "/bin") return res.writeHead(200, { "content-type": "application/zip" }).end("PK");
    res.writeHead(404).end();
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  siteBase = `http://127.0.0.1:${site.address().port}`;
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-web-"));
  process.env.PAC_DOCS_ALLOW_PRIVATE_FETCH = "1";
  try {
    ({ child, base } = await startLocalApp(root, dataDir));
  } finally {
    delete process.env.PAC_DOCS_ALLOW_PRIVATE_FETCH;
  }
});
after(async () => {
  await stop(child);
  site.close();
  await rm(dataDir, { recursive: true, force: true });
});

test("readCard：og 信息、相对地址转绝对、公众号变量", () => {
  const c = readCard("https://ex.com/post/1", ARTICLE);
  assert.equal(c.title, "如何写好周报 & 总结");
  assert.equal(c.description, "三个要点");
  assert.equal(c.image, "https://ex.com/cover.png");
  assert.equal(c.icon, "https://ex.com/fav.ico");
  assert.equal(c.siteName, "效率笔记");
  assert.equal(c.kind, "web");
  const wx = readCard(
    "https://mp.weixin.qq.com/s/abc",
    `<html><script>var msg_title = "公众号标题"; var msg_desc = "摘要"; var msg_cdn_url = "https://mmbiz.qpic.cn/x.jpg";</script><strong id="js_name">某某号</strong></html>`,
  );
  assert.equal(wx.kind, "wechat");
  assert.equal(wx.title, "公众号标题");
  assert.equal(wx.description, "摘要");
  assert.equal(wx.image, "https://mmbiz.qpic.cn/x.jpg");
  assert.equal(wx.siteName, "某某号");
});

test("extractArticle：只取正文、去掉脚本/导航/表单、图片用 data-src 并转绝对地址", () => {
  const { title, json } = extractArticle("https://ex.com/post/1", ARTICLE);
  assert.equal(title, "如何写好周报 & 总结");
  schema().nodeFromJSON(json).check();
  const md = jsonToMarkdown(json);
  assert.match(md, /剪存自 \[效率笔记\]\(https:\/\/ex\.com\/post\/1\)/);
  assert.match(md, /^# 如何写好周报$/m);
  assert.match(md, /\*\*先写结论\*\*/);
  assert.match(md, /\[详见\]\(https:\/\/ex\.com\/more\)/);
  assert.match(md, /https:\/\/ex\.com\/pic\.png/);
  assert.match(md, /^- 数据$/m);
  for (const junk of ["alert", "首页", "版权所有", "color:red", "data:image"]) assert.ok(!md.includes(junk), junk);
});

test("fetchPage：默认拒绝内网地址（包括重定向到内网）、拒绝非网页、跟随重定向", async () => {
  await assert.rejects(fetchPage(`${siteBase}/a`, { allowPrivate: false }), /内网/);
  await assert.rejects(fetchPage("http://[::1]/", { allowPrivate: false }), /内网/);
  await assert.rejects(fetchPage("ftp://ex.com/x", { allowPrivate: false }), /http/);
  await assert.rejects(fetchPage("http://u:p@ex.com/", { allowPrivate: false }), /账号密码/);
  const page = await fetchPage(`${siteBase}/hop`, { allowPrivate: true });
  assert.equal(page.url, `${siteBase}/a`);
  assert.match(page.html, /如何写好周报/);
  await assert.rejects(fetchPage(`${siteBase}/bin`, { allowPrivate: true }), /不是网页/);
});

test("api/unfurl 和 api/clip：卡片信息、剪存成新文档", async () => {
  const card = await ok(`api/unfurl?url=${encodeURIComponent(`${siteBase}/a`)}`);
  assert.equal(card.title, "如何写好周报 & 总结");
  assert.equal(card.image, `${siteBase}/cover.png`);
  assert.equal((await call(`api/unfurl?url=${encodeURIComponent("not a url")}`)).status, 400);
  const folder = await ok("api/docs", { method: "POST", body: { title: "剪存" } });
  const doc = await ok("api/clip", { method: "POST", body: { url: `${siteBase}/a`, parentId: folder.id } });
  assert.equal(doc.title, "如何写好周报 & 总结");
  assert.equal(doc.parentId, folder.id);
  const { markdown } = await ok(`api/docs/${doc.id}/markdown`);
  assert.match(markdown, /先写结论/);
  assert.match(markdown, /剪存自/);
});

test("版本管理：创建版本、列表、同名冲突、从版本再建版本仍挂在主版本下", async () => {
  const main = await ok("api/docs", { method: "POST", body: { title: "产品手册", markdown: "V1 内容" } });
  const v2 = await ok(`api/docs/${main.id}/versions`, { method: "POST", body: { name: "V2.0" } });
  assert.equal(v2.versionOf, main.id);
  assert.equal(v2.versionName, "V2.0");
  assert.equal(v2.title, "产品手册");
  assert.match((await ok(`api/docs/${v2.id}/markdown`)).markdown, /V1 内容/);
  assert.equal((await call(`api/docs/${main.id}/versions`, { method: "POST", body: { name: "V2.0" } })).status, 409);
  assert.equal((await call(`api/docs/${main.id}/versions`, { method: "POST", body: { name: " " } })).status, 400);
  const v3 = await ok(`api/docs/${v2.id}/versions`, { method: "POST", body: { name: "V3.0" } });
  assert.equal(v3.versionOf, main.id);
  for (const id of [main.id, v2.id, v3.id]) {
    const { versions } = await ok(`api/docs/${id}/versions`);
    assert.deepEqual(versions.map((v) => [v.main, v.versionName]), [[true, null], [false, "V2.0"], [false, "V3.0"]]);
  }
});

test("linkCard markdown 无损往返；docx 导出不报错", async () => {
  const doc = {
    type: "doc",
    content: [{ type: "linkCard", attrs: { url: "https://mp.weixin.qq.com/s/abc", title: "标题 \"引号\"", description: "摘要", image: "https://x/y.jpg", siteName: "某号", icon: "", kind: "wechat" } }],
  };
  schema().nodeFromJSON(doc).check();
  const md = jsonToMarkdown(doc);
  assert.match(md, /^::link\{/m);
  const back = markdownToJson(md);
  const { "block-id": _, ...attrs } = back.content[0].attrs;
  assert.deepEqual(attrs, Object.fromEntries(Object.entries(doc.content[0].attrs).filter(([, v]) => v !== "")));
  const meta = await ok("api/docs", { method: "POST", body: { title: "卡片", markdown: md } });
  const res = await fetch(`${base}/api/docs/${meta.id}/export?format=docx`);
  assert.equal(res.status, 200);
  assert.ok((await res.arrayBuffer()).byteLength > 1000);
});

test("asset.upload：只收位图、按内容命名、返回可插入的 markdown", async () => {
  const dir = join(dataDir, "mcp-assets");
  await mkdir(dir, { recursive: true });
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const r = await uploadImageAsset(dir, { base64: `data:image/png;base64,${png.toString("base64")}`, mimeType: "image/png", alt: "柴犬 [水彩]" });
  assert.match(r.url, /^api\/assets\/[a-f0-9]{32}\.png$/);
  assert.equal(r.markdown, `![柴犬  水彩 ](${r.url})`);
  assert.deepEqual(await readFile(join(dir, r.url.split("/").pop())), png);
  await assert.rejects(uploadImageAsset(dir, { base64: "PHN2Zz4=", mimeType: "image/svg+xml" }), /png/);
  await assert.rejects(uploadImageAsset(dir, { base64: "", mimeType: "image/png" }), /为空/);
  await assert.rejects(uploadImageAsset(dir, { path: "~/a.png" }), /升级 ACO/);
});

test("asset.upload：接近 10MB 的图片能通过 MCP 上传", async () => {
  const body = Buffer.alloc(9.9 * 1024 * 1024, 7);
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "asset.upload", arguments: { base64: body.toString("base64"), mimeType: "image/png" } } }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).result.structuredContent.size, body.length);
});

test("子页面列表 markdown 往返，docx 导出", async () => {
  const doc = { type: "doc", content: [{ type: "subpagesBlock", attrs: { title: "项目文档", view: "card" } }] };
  schema().nodeFromJSON(doc).check();
  const md = jsonToMarkdown(doc);
  assert.match(md, /^::subpages\{/m);
  const back = markdownToJson(md);
  assert.equal(back.content[0].attrs.title, "项目文档");
  assert.equal(back.content[0].attrs.view, "card");
  const meta = await ok("api/docs", { method: "POST", body: { title: "父", markdown: md } });
  assert.equal((await fetch(`${base}/api/docs/${meta.id}/export?format=docx`)).status, 200);
});

test("自定义模板：整篇保存、列表带标题预览、从模板新建、删除", async () => {
  const content = [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "周报" }] },
    { type: "paragraph", content: [{ type: "text", text: "本周进展：" }] },
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "风险" }] },
  ];
  const t = await ok("api/templates", { method: "POST", body: { name: "团队周报", content } });
  const { templates } = await ok("api/templates");
  const mine = templates.find((x) => x.id === t.id);
  assert.deepEqual(mine.preview, ["周报", "风险"]);
  assert.equal(mine.content, undefined);
  const folder = await ok("api/docs", { method: "POST", body: { title: "周报夹" } });
  const doc = await ok(`api/templates/${t.id}/use`, { method: "POST", body: { parentId: folder.id } });
  assert.equal(doc.title, "团队周报");
  assert.equal(doc.parentId, folder.id);
  assert.match((await ok(`api/docs/${doc.id}/markdown`)).markdown, /本周进展：/);
  assert.equal((await call("api/templates", { method: "POST", body: { name: "", content } })).status, 400);
  await ok(`api/templates/${t.id}`, { method: "DELETE" });
  assert.equal((await call(`api/templates/${t.id}/use`, { method: "POST", body: {} })).status, 404);
});

test("高亮块里段落后接列表、代码块：markdown 往返不粘连", () => {
  const md = ':::callout{emoji="✨" color="blue"}\n**AI 速览**\n\n- 收入增长 20%\n- 留存 40%\n\n```js\nx\n```\n:::';
  const json = markdownToJson(md);
  assert.deepEqual(json.content[0].content.map((n) => n.type), ["paragraph", "bulletList", "codeBlock"]);
  assert.equal(jsonToMarkdown(json).trim(), md);
});

test("词典解析：英文释义合并词性、取音标和发音；百科摘要跳过消歧义页", () => {
  const en = parseEnglish([
    { word: "run", phonetic: "", phonetics: [{ text: "/rʌn/" }, { audio: "https://a/run.mp3" }], meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "move fast", example: "I run." }] }] },
    { word: "run", meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "operate" }] }, { partOfSpeech: "noun", definitions: [{ definition: "an act of running" }] }] },
  ]);
  assert.equal(en.phonetic, "/rʌn/");
  assert.equal(en.audio, "https://a/run.mp3");
  assert.deepEqual(en.meanings.map((m) => [m.pos, m.defs.length]), [["verb", 2], ["noun", 1]]);
  assert.equal(parseEnglish({ title: "No Definitions Found" }), null);
  assert.equal(parseWiki({ type: "disambiguation", extract: "x" }, "zh"), null);
  const w = parseWiki({ type: "standard", title: "飞书", description: "协作平台", extract: "飞书是……", content_urls: { desktop: { page: "https://zh.wikipedia.org/wiki/飞书" } } }, "zh");
  assert.equal(w.title, "飞书");
  assert.equal(w.url, "https://zh.wikipedia.org/wiki/飞书");
  assert.equal(parseBaike({}), null);
  const b = parseBaike({ title: "飞书", desc: "一站式企业沟通与协作平台", abstract: "飞书是……", url: "http://baike.baidu.com/item/x/1" });
  assert.deepEqual(b, { title: "飞书", description: "一站式企业沟通与协作平台", extract: "飞书是……", url: "https://baike.baidu.com/item/x/1" });
});

test("快捷方式：添加到别的文件夹、同位置和重复被拒、搜索不重复、原文档删除后失效", async () => {
  const folder = await ok("api/docs", { method: "POST", body: { title: "共享资料" } });
  const target = await ok("api/docs", { method: "POST", body: { title: "季度复盘快捷", markdown: "复盘正文独有词" } });
  const sc = await ok(`api/docs/${target.id}/shortcut`, { method: "POST", body: { parentId: folder.id } });
  assert.equal(sc.shortcutOf, target.id);
  assert.equal(sc.parentId, folder.id);
  assert.equal(sc.title, "季度复盘快捷");
  // 快捷方式的快捷方式指向原文档
  const other = await ok("api/docs", { method: "POST", body: { title: "另一个文件夹" } });
  const sc2 = await ok(`api/docs/${sc.id}/shortcut`, { method: "POST", body: { parentId: other.id } });
  assert.equal((await call(`api/docs/${target.id}/shortcut`, { method: "POST", body: { parentId: null } })).status, 400, "原文档就在根目录");
  assert.equal(sc2.shortcutOf, target.id);
  await call(`api/docs/${sc2.id}`, { method: "DELETE" });
  assert.equal((await call(`api/docs/${target.id}/shortcut`, { method: "POST", body: { parentId: folder.id } })).status, 409);
  assert.equal((await call(`api/docs/${target.id}/shortcut`, { method: "POST", body: { parentId: sc.id } })).status, 400);
  const { docs } = await ok("api/docs");
  assert.ok(docs.some((d) => d.id === sc.id && d.shortcutOf === target.id));
  const hits = (await ok(`api/search?q=${encodeURIComponent("季度复盘快捷")}`)).hits;
  assert.deepEqual(hits.map((h) => h.docId), [target.id]);
  await call(`api/docs/${target.id}`, { method: "DELETE" });
  const after = await call(`api/docs/${target.id}/shortcut`, { method: "POST", body: { parentId: other.id } });
  assert.ok([400, 404].includes(after.status), `回收站里的文档不能添加快捷方式：${after.status}`);
  // 快捷方式自己还在，客户端按「目标不在列表里」显示为已失效
  const left = (await ok("api/docs")).docs;
  assert.ok(left.some((d) => d.id === sc.id) && !left.some((d) => d.id === target.id));
});
