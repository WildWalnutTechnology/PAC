// 飞书「插入多样内容」与文档功能：网页/HTML/按钮/倒计时/投票块的 markdown 往返，
// 双向链接、章节编号/文档信息开关、音视频 Range 请求、Word 导出兜底。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const json = (body, method = "POST") => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const rest = async (path, init) => {
  const res = await fetch(`${base}/${path}`, init);
  assert.ok(res.ok, `${path} → ${res.status}`);
  return res.json();
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-widgets-"));
  const s = await startLocalApp(root, dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

const strip = (attrs) => {
  const { "block-id": _, ...rest } = attrs ?? {};
  return rest;
};

test("小组件块的 markdown 无损往返", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "embedBlock", attrs: { kind: "html", url: "", html: '<b class="x">"引号"</b>\n<script>1</script>', title: "", height: 300 } },
      { type: "embedBlock", attrs: { kind: "web", url: "https://www.bilibili.com/video/BV1GJ411x7h7?p=2", html: "", title: "哔哩哔哩", height: 420 } },
      { type: "buttonBlock", attrs: { text: "立即报名", url: "https://a.example/?q=1&b=2", action: "link", color: "green", align: "center" } },
      { type: "countdownBlock", attrs: { title: "产品发布", target: "2026-12-31T10:00:00.000Z" } },
      {
        type: "pollBlock",
        attrs: {
          title: "团建去哪",
          options: [{ id: "a", text: "爬山" }, { id: "b", text: "露营 \"湖边\"" }],
          votes: { a: [{ id: "u1", label: "小王" }], b: [] },
          multi: true,
          anonymous: false,
          closed: false,
        },
      },
      { type: "paragraph", content: [{ type: "text", text: "结尾" }] },
    ],
  };
  // schema 能装下这些节点
  schema().nodeFromJSON(doc);
  const md = jsonToMarkdown(doc);
  assert.match(md, /^::embed\{kind="html" html=/m);
  assert.match(md, /^::button\{text="立即报名"/m);
  assert.match(md, /^::countdown\{/m);
  assert.match(md, /^::poll\{/m);
  const back = markdownToJson(md);
  assert.deepEqual(back.content.map((n) => n.type), doc.content.map((n) => n.type));
  for (let i = 0; i < 5; i++) {
    const want = Object.fromEntries(Object.entries(doc.content[i].attrs).filter(([, v]) => v !== "" && v !== null));
    assert.deepEqual(strip(back.content[i].attrs), want, doc.content[i].type);
  }
  // 再转一次 markdown 完全一致
  assert.equal(jsonToMarkdown(back), md);
});

test("按钮的执行操作和飞书 16 色：创建副本 / 关注文档更新往返不丢；旧按钮默认打开链接", () => {
  const doc = {
    type: "doc",
    content: [
      { type: "buttonBlock", attrs: { text: "创建副本", url: "", action: "copy", color: "l-blue", align: "left" } },
      { type: "buttonBlock", attrs: { text: "关注文档更新", url: "", action: "follow", color: "dark", align: "right" } },
    ],
  };
  const md = jsonToMarkdown(doc);
  assert.match(md, /action="copy"/);
  const back = markdownToJson(md);
  assert.deepEqual(back.content.map((n) => [n.attrs.action, n.attrs.color]), [["copy", "l-blue"], ["follow", "dark"]]);
  const old = markdownToJson('::button{text="报名" url="https://a.example"}\n');
  assert.equal(old.content[0].attrs.action ?? "link", "link");
});

test("双向链接：列出引用了当前文档的文档和所在块", async () => {
  const target = await rest("api/docs", json({ title: "设计规范" }));
  const a = await rest("api/docs", json({ title: "周报", markdown: `本周参考了 [[doc:${target.id}|设计规范]]\n\n无关段落` }));
  await rest("api/docs", json({ title: "无关文档", markdown: "没有引用" }));
  const self = await rest("api/docs", json({ title: "自引用", markdown: "x" }));
  const { docs } = await rest(`api/docs/${target.id}/backlinks`);
  assert.equal(docs.length, 1);
  assert.equal(docs[0].docId, a.id);
  assert.equal(docs[0].title, "周报");
  assert.equal(docs[0].count, 1);
  assert.match(docs[0].refs[0].snippet, /本周参考了/);
  assert.ok(docs[0].refs[0].blockId);
  // 被引用的文档移到回收站后不再出现
  await rest(`api/docs/${a.id}/trash`, json({}));
  assert.equal((await rest(`api/docs/${target.id}/backlinks`)).docs.length, 0);
  assert.equal((await rest(`api/docs/${self.id}/backlinks`)).docs.length, 0);
});

test("章节编号、文档信息开关随文档保存，副本也带上", async () => {
  const d = await rest("api/docs", json({ title: "编号" }));
  let meta = await rest(`api/docs/${d.id}`, json({ headingNumbers: true, hideInfo: true }, "PATCH"));
  assert.equal(meta.headingNumbers, true);
  assert.equal(meta.hideInfo, true);
  const copy = await rest(`api/docs/${d.id}/duplicate`, json({}));
  assert.equal(copy.headingNumbers, true);
  assert.equal(copy.hideInfo, true);
  meta = await rest(`api/docs/${d.id}`, json({ headingNumbers: null, hideInfo: null }, "PATCH"));
  assert.ok(!meta.headingNumbers);
  assert.ok(!meta.hideInfo);
});

test("音视频：允许 50MB 内上传，支持 Range 拖动进度", async () => {
  const body = new Uint8Array(12 * 1024 * 1024);
  for (let i = 0; i < body.length; i++) body[i] = i % 251;
  const up = await rest("api/assets?name=demo.mp4", { method: "POST", headers: { "content-type": "video/mp4" }, body });
  assert.match(up.url, /\.mp4$/);
  const full = await fetch(`${base}/${up.url}`, { method: "GET" });
  assert.equal(full.status, 200);
  assert.equal(full.headers.get("accept-ranges"), "bytes");
  assert.equal(full.headers.get("content-type"), "video/mp4");
  await full.arrayBuffer();
  const part = await fetch(`${base}/${up.url}`, { headers: { range: "bytes=100-199" } });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-range"), `bytes 100-199/${body.length}`);
  const got = new Uint8Array(await part.arrayBuffer());
  assert.equal(got.length, 100);
  assert.equal(got[0], 100 % 251);
  const tail = await fetch(`${base}/${up.url}`, { headers: { range: "bytes=-10" } });
  assert.equal(tail.status, 206);
  assert.equal((await tail.arrayBuffer()).byteLength, 10);
  const bad = await fetch(`${base}/${up.url}`, { headers: { range: `bytes=${body.length + 5}-` } });
  assert.equal(bad.status, 416);
  await bad.arrayBuffer();
  // 普通附件仍是 10MB 上限
  const big = await fetch(`${base}/api/assets?name=a.bin`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body });
  assert.equal(big.status, 413);
});

test("Word 导出包含小组件的文字兜底", async () => {
  const md = [
    '::embed{url="https://www.youtube.com/watch?v=abc" title="YouTube"}',
    "",
    '::button{text="报名入口" url="https://a.example"}',
    "",
    '::poll{title="午饭" options="[{\\"id\\":\\"a\\",\\"text\\":\\"面\\"}]" votes="{\\"a\\":[{\\"id\\":\\"u\\",\\"label\\":\\"甲\\"}]}"}',
    "",
  ].join("\n");
  const d = await rest("api/docs", json({ title: "导出", markdown: md }));
  const res = await fetch(`${base}/api/docs/${d.id}/export?format=docx`);
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml").async("string");
  assert.match(xml, /youtube\.com/);
  assert.match(xml, /报名入口/);
  assert.match(xml, /面：1 票/);
});
