// 导出与下载修复：空白标题文件名兜底、Content-Disposition ASCII + UTF-8、Word 导出代码块与带底色表格。

import { test, before, after } from "node:test";
import { Marked } from "marked";
import { exportMarkdown, markdownToJson } from "../src/shared/markdown.js";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;
const A = { kind: "user", id: "alice", label: "Alice" };

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs-export-"));
  ({ child, base } = await startLocalApp(root, dataDir));
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

test("空白标题文档导出不会生成隐藏点文件，且带 ASCII filename 兜底", async () => {
  const created = await fetch(`${base}/api/docs`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A) },
    body: JSON.stringify({ title: "", markdown: "测试正文内容" }),
  }).then((r) => r.json());

  const mdRes = await fetch(`${base}/api/docs/${created.id}/export?format=markdown`, {
    headers: { "x-pac-visitor": JSON.stringify(A) },
  });
  assert.equal(mdRes.status, 200);
  const mdCd = mdRes.headers.get("content-disposition") ?? "";
  assert.match(mdCd, /filename="[^"]+\.md"/);
  assert.ok(decodeURIComponent(mdCd).includes("未命名文档.md"), `got ${mdCd}`);
  assert.match(await mdRes.text(), /测试正文内容/);

  const docxRes = await fetch(`${base}/api/docs/${created.id}/export?format=docx`, {
    headers: { "x-pac-visitor": JSON.stringify(A) },
  });
  assert.equal(docxRes.status, 200);
  const docxCd = docxRes.headers.get("content-disposition") ?? "";
  assert.match(docxCd, /filename="[^"]+\.docx"/);
  assert.ok(decodeURIComponent(docxCd).includes("未命名文档.docx"), `got ${docxCd}`);
  const buf = Buffer.from(await docxRes.arrayBuffer());
  assert.ok(buf.length > 500 && buf[0] === 0x50 && buf[1] === 0x4b, "valid docx zip");
});

test("下载与复制 Markdown 使用同一标题和引用，保留表格、列表和代码里的原文", async () => {
  const headers = { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A) };
  const title = "报价";
  const markdown = [
    ':::callout{emoji="⚠️" color="red"}',
    "**注意**", "", "- 第一项", "- 第二项", ":::",
    "", "## 明细", "",
    "| 产品 | 售价 |", "| --- | ---: |", "| A\\|B | **30 元** |",
    "", "```text", ":::callout", "", "", "::: ", "```",
  ].join("\n");
  const created = await fetch(`${base}/api/docs`, {
    method: "POST", headers, body: JSON.stringify({ title, markdown }),
  }).then((r) => r.json());
  const url = `${base}/api/docs/${created.id}`;
  const download = await fetch(`${url}/export?format=markdown`, { headers }).then((r) => r.text());
  assert.ok(download.startsWith("# 报价\n\n> ⚠️ **注意**\n>\n> - 第一项\n> - 第二项\n\n## 明细\n\n|"), download);
  assert.match(download, /\|\n\n```text\n:::callout\n\n\n::: /);
  assert.match(download, /\n\| 产品 \| 售价 +\|\n\| ---- \|/);
  const table = new Marked().lexer(download).find((t) => t.type === "table");
  assert.deepEqual(table.align, [null, "right"]);
  assert.deepEqual(table.rows[0].map((cell) => cell.text), ["A|B", "**30 元**"]);

  const doc = markdownToJson(markdown);
  assert.equal(exportMarkdown(doc, title), download);
  assert.equal(exportMarkdown(doc), download.slice("# 报价\n\n".length));
  assert.equal(exportMarkdown(markdownToJson("# 报价\n\n正文"), title), "# 报价\n\n正文");
  const internal = await fetch(`${url}/markdown`, { headers }).then((r) => r.json());
  assert.match(internal.markdown, /^:::callout\{emoji="⚠️" color="red"\}/);
});

test("导出 Word (.docx) 保留代码块内容与表格单元格文本", async () => {
  const md = [
    "```js",
    'console.log("hello-docx-123");',
    "```",
    "",
    "| 指标 | 数值 |",
    "| --- | --- |",
    "| 命中 | 99% |",
  ].join("\n");
  const created = await fetch(`${base}/api/docs`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-pac-visitor": JSON.stringify(A) },
    body: JSON.stringify({ title: "代码与表格导出", markdown: md }),
  }).then((r) => r.json());

  const docxRes = await fetch(`${base}/api/docs/${created.id}/export?format=docx`, {
    headers: { "x-pac-visitor": JSON.stringify(A) },
  });
  assert.equal(docxRes.status, 200);
  const docxBuf = Buffer.from(await docxRes.arrayBuffer());

  const imported = await fetch(`${base}/api/import?format=docx&title=roundtrip`, {
    method: "POST",
    headers: { "x-pac-visitor": JSON.stringify(A) },
    body: docxBuf,
  }).then((r) => r.json());
  const roundtrip = await fetch(`${base}/api/docs/${imported.id}/markdown`, {
    headers: { "x-pac-visitor": JSON.stringify(A) },
  }).then((r) => r.json());
  assert.ok(roundtrip.markdown.includes("hello-docx-123"), `missing code in: ${roundtrip.markdown}`);
  assert.ok(roundtrip.markdown.includes("99%"), `missing table cell in: ${roundtrip.markdown}`);
});

test("Word 导出内嵌图片原始字节，保留音频链接，损坏的图片不泄漏编码", async () => {
  const { default: JSZip } = await import("jszip");
  const { exportDocx } = await import("../src/server/importexport.js");
  const { schema } = await import("../src/shared/schema.js");
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const href = "pac-app:pac.files?target=Documents%2Ftest.wav";
  const pm = schema().nodeFromJSON({
    type: "doc",
    content: [
      { type: "image", attrs: { src: "data:image/png;base64," + png } },
      { type: "image", attrs: { src: "data:image/jpeg;base64,AAAA", alt: "损坏图片" } },
      { type: "paragraph", content: [
        { type: "text", text: "试听", marks: [{ type: "link", attrs: { href } }] },
      ] },
    ],
  });
  const zip = await JSZip.loadAsync(await exportDocx("媒体", pm, dataDir));
  const xml = await zip.file("word/document.xml").async("string");
  assert.doesNotMatch(xml, /base64,/);
  assert.match(xml, /损坏图片/);
  assert.match(xml, /<w:drawing>/);
  assert.deepEqual(await zip.file(/^word\/media\/.*\.png$/)[0].async("nodebuffer"), Buffer.from(png, "base64"));
  assert.ok((await zip.file("word/_rels/document.xml.rels").async("string")).includes(href));
});

test("Word 嵌入音频附件和已关联的云电脑音频，按文档隔离，原文件可下载", async () => {
  const { default: JSZip } = await import("jszip");
  const headers = { "x-pac-visitor": JSON.stringify(A) };
  const wav = Buffer.from("524946462800000057415645666d74201000000001000100401f0000803e000002001000646174610400000001000200", "hex");
  const asset = await fetch(base + "/api/assets?name=test.wav", {
    method: "POST", headers: { ...headers, "content-type": "audio/wav" }, body: wav,
  }).then((r) => r.json());
  const href = "pac-app:pac.files?target=Documents%2Fsample.wav";
  const create = async () => {
    const doc = await fetch(base + "/api/docs", {
      method: "POST", headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ title: "测试", markdown: `[试听](${href})\n\n[📎 test.wav](${asset.url})` }),
    }).then((r) => r.json());
    return base + "/api/docs/" + doc.id;
  };
  const doc = await create();
  const path = "/audio?href=" + encodeURIComponent(href);
  const upload = (body) => fetch(doc + path, { method: "PUT", headers, body });
  assert.equal((await upload("not audio")).status, 400);
  assert.equal((await upload(wav)).status, 200);
  const audio = await fetch(doc + path, { headers });
  assert.equal(audio.headers.get("content-type"), "audio/wav");
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), wav);
  const guest = { "x-pac-visitor": JSON.stringify({ kind: "guest", id: "visitor", label: "Visitor" }) };
  assert.equal((await fetch(doc + path, { headers: guest })).status, 403);
  const other = await create();
  assert.equal((await fetch(other + path, { headers })).status, 404);
  assert.equal((await fetch(doc + path.replace("sample", "other"), { headers })).status, 404);
  for (const [id, count] of [[doc, 2], [other, 1]]) {
    const res = await fetch(id + "/export?format=docx", { headers });
    assert.equal(res.headers.get("x-pac-missing-audio"), String(2 - count));
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const objects = zip.file(/^word\/embeddings\/.*\.bin$/);
    assert.equal(objects.length, count);
    for (const file of objects) assert.ok((await file.async("nodebuffer")).includes(wav));
  }
});
