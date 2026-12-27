// 飞书「文档小组件」第三批：目录导航、时间轴、词条、快译的 markdown 往返与 Word 导出兜底，
// 文字排版助手、批量设置格式、词条匹配的纯函数。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { EditorState } from "@tiptap/pm/state";

import { schema } from "../src/shared/schema.js";
import { markdownToJson, jsonToMarkdown } from "../src/shared/markdown.js";
import {
  typesetText,
  typesetScan,
  typesetApply,
  applyBatchFormat,
  batchTargets,
  findTermMatches,
  collectHeadings,
  translateMarkdown,
} from "../src/shared/nodes2.js";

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
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-widgets3-"));
  const s = await startLocalApp(root, dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

const strip = (attrs) => {
  // 块 id 和其它功能加的全局属性（值为 null）不参与比较
  const { "block-id": _, ...rest } = attrs ?? {};
  return Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== null));
};

const SAMPLE = [
  { type: "tocBlock", attrs: { title: "本文目录", maxLevel: 2, numbered: true } },
  {
    type: "timelineBlock",
    attrs: {
      title: "里程碑",
      layout: "horizontal",
      events: [
        { id: "a", date: "2026-01-05", title: "立项", desc: "确定 \"范围\"", color: "blue" },
        { id: "b", date: "2026-03-01", title: "上线", desc: "", color: "green" },
      ],
    },
  },
  { type: "glossaryBlock", attrs: { title: "词条", terms: [{ id: "t1", term: "OKR", definition: "目标与关键结果" }, { id: "t2", term: "飞书", definition: "协作平台\n第二行" }] } },
  { type: "translateBlock", attrs: { source: "你好，世界", target: "ja", translation: "こんにちは、世界" } },
];

test("小组件块的 markdown 无损往返", () => {
  const doc = { type: "doc", content: [...SAMPLE, { type: "paragraph", content: [{ type: "text", text: "结尾" }] }] };
  schema().nodeFromJSON(doc);
  const md = jsonToMarkdown(doc);
  assert.match(md, /^::toc\{title="本文目录" maxLevel="2" numbered="true"\}$/m);
  assert.match(md, /^::timeline\{/m);
  assert.match(md, /^::glossary\{/m);
  assert.match(md, /^::translate\{source="你好，世界" target="ja"/m);
  const back = markdownToJson(md);
  assert.deepEqual(back.content.map((n) => n.type), doc.content.map((n) => n.type));
  for (let i = 0; i < SAMPLE.length; i++) {
    assert.deepEqual(strip(back.content[i].attrs), SAMPLE[i].attrs, SAMPLE[i].type);
    assert.ok(back.content[i].attrs["block-id"], "有块 id");
  }
  assert.equal(jsonToMarkdown(back), md);
  // 默认值的块也能往返
  const empty = schema().nodeFromJSON(markdownToJson("::toc\n\n::timeline\n\n::glossary\n\n::translate\n"));
  assert.deepEqual(empty.content.content.map((n) => n.type.name), ["tocBlock", "timelineBlock", "glossaryBlock", "translateBlock"]);
  assert.deepEqual(strip(empty.child(0).attrs), { title: "目录", maxLevel: 3, numbered: false });
  assert.deepEqual(strip(empty.child(1).attrs), { title: "", layout: "vertical", events: [] });
  assert.deepEqual(strip(empty.child(3).attrs), { source: "", target: "en", translation: "" });
});

test("快译写回用的 markdown 能解析回同一个块", () => {
  const md = translateMarkdown({ source: "Line 1\n\"q\"", target: "en", translation: "第一行" });
  const back = markdownToJson(md);
  assert.equal(back.content[0].type, "translateBlock");
  assert.equal(back.content[0].attrs.source, "Line 1\n\"q\"");
  assert.equal(back.content[0].attrs.translation, "第一行");
});

test("Word 导出包含小组件的文字兜底", async () => {
  const md = [
    "# 第一章",
    "",
    jsonToMarkdown({ type: "doc", content: SAMPLE }),
    "",
    "## 第一节",
    "",
  ].join("\n");
  const d = await rest("api/docs", json({ title: "导出", markdown: md }));
  const res = await fetch(`${base}/api/docs/${d.id}/export?format=docx`);
  assert.equal(res.status, 200);
  const buf = Buffer.from(await res.arrayBuffer());
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buf);
  const xml = await zip.file("word/document.xml").async("string");
  assert.match(xml, /本文目录/);
  assert.match(xml, /1\.1 第一节/);
  assert.match(xml, /里程碑/);
  assert.match(xml, /2026-01-05/);
  assert.match(xml, /立项/);
  assert.match(xml, /OKR：目标与关键结果/);
  assert.match(xml, /日语/);
  assert.match(xml, /こんにちは、世界/);
});

// ---------- 纯函数 ----------

test("排版规则：中英文空格", () => {
  assert.equal(typesetText("使用PAC文档3分钟", ["pangu"]), "使用 PAC 文档 3 分钟");
  assert.equal(typesetText("已经有 空格 的 PAC 文档", ["pangu"]), "已经有 空格 的 PAC 文档");
  assert.equal(typesetText("iPhone15发布", ["pangu"]), "iPhone15 发布");
});

test("排版规则：半角标点改全角", () => {
  assert.equal(typesetText("你好,世界!真的吗?是的;好:", ["punct"]), "你好，世界！真的吗？是的；好：");
  assert.equal(typesetText("今天下雨. 明天晴.", ["punct"]), "今天下雨。明天晴。");
  assert.equal(typesetText("备注(可选)", ["punct"]), "备注（可选）");
  // 英文、数字、文件名、省略号不动
  assert.equal(typesetText("Hello, world. v1.2 文件.txt (abc)", ["punct"]), "Hello, world. v1.2 文件.txt (abc)");
  assert.equal(typesetText("等等...", ["punct"]), "等等...");
  assert.equal(typesetText("时间 10:30", ["punct"]), "时间 10:30");
});

test("排版规则：连续空格、组合", () => {
  assert.equal(typesetText("多个   空格  这里", ["spaces"]), "多个 空格 这里");
  assert.equal(typesetText("   开头的缩进保留", ["spaces"]), "   开头的缩进保留");
  assert.equal(typesetText("用PAC写文档,很方便  对吧?"), "用 PAC 写文档，很方便 对吧？");
});

const S = () => schema();
const state = (content) => EditorState.create({ schema: S(), doc: S().nodeFromJSON({ type: "doc", content }) });
const p = (...content) => ({ type: "paragraph", content: content.length ? content : undefined });
const t = (text, marks) => ({ type: "text", text, ...(marks ? { marks } : {}) });

test("排版助手：在一个事务里改正，保留格式，不碰代码", () => {
  const st = state([
    p(t("使用"), t("PAC", [{ type: "bold" }]), t("文档,很好")),
    p(),
    p(),
    p(),
    p(t("代码"), t("a,b", [{ type: "code" }]), t("结束")),
    { type: "codeBlock", content: [t("中文,abc")] },
    p(t("末尾")),
  ]);
  const counts = typesetScan(st.doc);
  assert.equal(counts.pangu, 2);
  assert.equal(counts.punct, 1);
  assert.equal(counts.emptyParas, 2);
  const tr = st.tr;
  const done = typesetApply(tr, ["punct", "pangu", "spaces", "emptyParas"]);
  assert.equal(done.pangu, 2);
  assert.equal(done.emptyParas, 2);
  const doc = tr.doc;
  assert.equal(doc.child(0).textContent, "使用 PAC 文档，很好");
  // 加粗仍只在 PAC 上
  const bold = [];
  doc.child(0).forEach((c) => c.marks.some((m) => m.type.name === "bold") && bold.push(c.text));
  assert.deepEqual(bold.map((x) => x.trim()), ["PAC"]);
  assert.equal(doc.child(1).content.size, 0);
  assert.equal(doc.child(2).type.name, "paragraph");
  assert.equal(doc.child(2).textContent, "代码a,b结束");
  assert.equal(doc.child(3).textContent, "中文,abc");
  assert.equal(doc.childCount, 5);
  assert.deepEqual(typesetScan(doc), { punct: 0, pangu: 0, spaces: 0, emptyParas: 0 });
});

test("批量设置格式：只改所选类型的块", () => {
  const st = state([
    { type: "heading", attrs: { level: 2 }, content: [t("二级 A")] },
    p(t("正文")),
    { type: "heading", attrs: { level: 2 }, content: [t("二级 B", [{ type: "textStyle", attrs: { color: "#f54a45" } }])] },
    { type: "heading", attrs: { level: 3 }, content: [t("三级")] },
    { type: "bulletList", content: [{ type: "listItem", content: [p(t("列表"))] }] },
  ]);
  assert.equal(batchTargets(st.doc, "h2").length, 2);
  assert.equal(batchTargets(st.doc, "list").length, 1);
  assert.equal(batchTargets(st.doc, "paragraph").length, 1);
  const tr = st.tr;
  const n = applyBatchFormat(tr, { target: "h2", color: "#245bdb", bg: "#ffffcc", bold: "on", italic: "on", align: "center" });
  assert.equal(n, 2);
  const doc = tr.doc;
  for (const i of [0, 2]) {
    const h = doc.child(i);
    assert.equal(h.attrs.textAlign, "center");
    const marks = h.firstChild.marks.map((m) => m.type.name).sort();
    assert.deepEqual(marks, ["bold", "highlight", "italic", "textStyle"]);
    assert.equal(h.firstChild.marks.find((m) => m.type.name === "textStyle").attrs.color, "#245bdb");
  }
  assert.equal(doc.child(1).firstChild.marks.length, 0);
  assert.equal(doc.child(3).attrs.textAlign, null);
  // 清除颜色、取消加粗
  const tr2 = EditorState.create({ schema: S(), doc }).tr;
  applyBatchFormat(tr2, { target: "headings", color: "", bold: "off", align: "left" });
  const h0 = tr2.doc.child(0);
  assert.equal(h0.attrs.textAlign, null);
  assert.deepEqual(h0.firstChild.marks.map((m) => m.type.name).sort(), ["highlight", "italic"]);
});

test("词条匹配：长词优先、英文按整词、不区分大小写", () => {
  const m = findTermMatches("PAC 文档和 pac docs 的 OKR，OKRs 不算；飞书文档", ["PAC", "OKR", "飞书", "飞书文档"]);
  assert.deepEqual(m.map((x) => x.term), ["PAC", "PAC", "OKR", "飞书文档"]);
  assert.deepEqual(findTermMatches("abc", []), []);
});

test("目录：收集标题，可限制层级", () => {
  const doc = S().nodeFromJSON({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [t("一")] },
      { type: "heading", attrs: { level: 3 }, content: [t("三")] },
      { type: "heading", attrs: { level: 2 }, content: [] },
      { type: "columns", content: [{ type: "column", content: [{ type: "heading", attrs: { level: 2 }, content: [t("栏里")] }] }, { type: "column", content: [p()] }] },
    ],
  });
  assert.deepEqual(collectHeadings(doc).map((h) => h.text), ["一", "三", "栏里"]);
  assert.deepEqual(collectHeadings(doc, 2).map((h) => h.text), ["一", "栏里"]);
});
