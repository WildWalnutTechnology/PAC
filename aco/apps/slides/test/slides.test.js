import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import test from "node:test";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import JSZip from "jszip";
import pptxgen from "pptxgenjs";
import { newPresentation } from "../src/templates.js";
import { hash } from "../src/library.js";
import { outline, replaceText, validateFile } from "../src/pptx.js";
import { attachChartWorkbooks } from "../src/chart-workbooks.js";
import { makeServer } from "../src/server.js";

const xml = (str) => new DOMParser().parseFromString(str, "application/xml");
const tags = (e, name) => [...e.getElementsByTagNameNS("*", name)];
const part = (zip, name) => zip.file(name).async("string");
const getBytes = async (response) => Buffer.from(await response.arrayBuffer());

test("templates have nine selectable PowerPoint layouts and true editable placeholders", async () => {
  for (const template of ["blank", "proposal", "progress", "research"]) {
    const bytes = await newPresentation({ template });
    validateFile("模板.pptx", bytes);
    const archive = await JSZip.loadAsync(bytes);
    const layouts = await Promise.all(
      archive
        .file(/^ppt\/slideLayouts\/slideLayout\d+\.xml$/)
        .map(async (file) => xml(await file.async("string"))),
    );
    assert.deepEqual(
      new Set(layouts.map((l) => l.documentElement.getAttribute("type"))),
      new Set([
        "title",
        "blank",
        "obj",
        "secHead",
        "twoObj",
        "twoTxTwoObj",
        "titleOnly",
        "objTx",
        "picTx",
      ]),
    );
    assert.equal(
      tags(
        layouts.find((l) => l.documentElement.getAttribute("type") === "title"),
        "ph",
      )[1].getAttribute("type"),
      "subTitle",
    );
    assert.equal(outline(bytes).length, template === "blank" ? 1 : 3);
  }
});

test("the document outline respects presentation order and replacement spans formatted runs", async () => {
  const deck = new pptxgen();
  deck.addSlide().addText([{ text: "设计", options: { bold: true } }, { text: "提案完成" }]);
  deck.addSlide().addText("第二页");
  const archive = await JSZip.loadAsync(await deck.write({ outputType: "nodebuffer" }));
  const doc = xml(await part(archive, "ppt/presentation.xml"));
  const ids = tags(doc, "sldId");
  ids[0].parentNode.insertBefore(ids[1], ids[0]);
  archive.file("ppt/presentation.xml", new XMLSerializer().serializeToString(doc));
  archive.file("customXml/item1.xml", "<original/>");
  const bytes = await archive.generateAsync({ type: "nodebuffer" });
  assert.deepEqual(
    outline(bytes).map((s) => s.text[0]),
    ["第二页", "设计提案完成"],
  );
  const result = await replaceText(bytes, "计提", "计方", 2);
  assert.equal(result.count, 1);
  assert.equal(outline(result.bytes)[1].text[0], "设计方案完成");
  const revised = await JSZip.loadAsync(result.bytes);
  assert.equal(await part(revised, "customXml/item1.xml"), "<original/>");
  assert.equal(
    await part(revised, "ppt/slides/slide2.xml"),
    await part(archive, "ppt/slides/slide2.xml"),
  );
  assert.equal((await replaceText(bytes, "找不到", "x")).bytes, bytes);
  assert.throws(() => validateFile("无效.pptx", Buffer.from("xxx")), /损坏|缺少/);
});

test("chart exports contain a real Excel worksheet, without replacing an existing workbook", async () => {
  const deck = new pptxgen();
  deck
    .addSlide()
    .addChart(deck.ChartType.bar, [{ name: "试验组", labels: ["甲", "乙"], values: [3, 8] }]);
  const raw = Buffer.from(await deck.write({ outputType: "nodebuffer" }));
  assert.equal(await attachChartWorkbooks(raw), raw);
  const archive = await JSZip.loadAsync(raw);
  const chart = xml(await part(archive, "ppt/charts/chart1.xml"));
  const external = tags(chart, "externalData")[0];
  external.parentNode.removeChild(external);
  archive.file("ppt/charts/chart1.xml", new XMLSerializer().serializeToString(chart));
  archive.remove("ppt/charts/_rels/chart1.xml.rels");
  archive.remove("ppt/embeddings");
  const built = await attachChartWorkbooks(await archive.generateAsync({ type: "nodebuffer" }));
  const result = await JSZip.loadAsync(built);
  const target = result.file(/^ppt\/embeddings\/.*\.xlsx$/)[0];
  assert.ok(target);
  const sheet = await JSZip.loadAsync(await target.async("uint8array"));
  const cells = tags(xml(await part(sheet, "xl/worksheets/sheet1.xml")), "c");
  const values = new Map(cells.map((c) => [c.getAttribute("r"), c.textContent]));
  assert.equal(values.get("B1"), "试验组");
  assert.equal(values.get("A3"), "乙");
  assert.equal(values.get("B3"), "8");
  const rels = tags(xml(await part(result, "ppt/charts/_rels/chart1.xml.rels")), "Relationship");
  const embedded = tags(xml(await part(result, "ppt/charts/chart1.xml")), "externalData")[0];
  assert.equal(
    embedded.getAttributeNS(
      "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
      "id",
    ),
    rels[0].getAttribute("Id"),
  );
  assert.equal(await attachChartWorkbooks(built), built);
});

test("only versioned presentation assets stay fresh across opens", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-slides-assets-"));
  const server = makeServer(join(dir, "files"), dir);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const response = await fetch(base);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const html = await response.text();
  const app = html.match(/src="(_assets\/[^/]+\/app\.js)"/)[1];
  const dirUrl = app.slice(0, -"app.js".length);
  assert.ok(html.includes('rel="modulepreload" href="' + dirUrl + 'editor.js"'));
  const policy = async (path) => {
    const head = await fetch(base + "/" + path, { method: "HEAD" });
    assert.equal(head.status, 200);
    return head.headers.get("cache-control");
  };
  for (const file of ["app.js", "editor.js", "styles.css", "slides.webp"]) {
    assert.equal(await policy(dirUrl + file), "public, max-age=31536000, immutable");
    assert.doesNotMatch(await policy(file), /immutable/);
  }
  assert.match(await policy(dirUrl + "index.html"), /no-store/);
  const library = await fetch(base + "/api/library");
  assert.match(library.headers.get("cache-control"), /no-store/);
  await library.body.cancel();
});

test("HTTP library, version conflict, original imports, MCP, rename and trash retain content", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "pac-presentation-test-"));
  const server = makeServer(join(dir, "files"), dir);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const req = (path, method = "GET", body, headers = {}) =>
    fetch(base + path, { method, body, headers });
  const json = (path, method, body) =>
    req(path, method, JSON.stringify(body), { "content-type": "application/json" });
  const name = "云端.pptx",
    route = "/api/file/" + encodeURIComponent(name);
  const bytes = await newPresentation({ template: "proposal", title: "示例" });
  assert.equal(
    (await req("/api/import?name=" + encodeURIComponent(name), "POST", bytes)).status,
    201,
  );
  assert.deepEqual(await getBytes(await req(route)), bytes);
  assert.equal(
    (await (await req("/api/import?name=" + encodeURIComponent(name), "POST", bytes)).json()).name,
    "云端 (2).pptx",
  );
  assert.equal((await req(route, "PUT", bytes)).status, 428);
  const changed = await replaceText(bytes, "设计提案", "体验评审");
  const updated = await req(route, "PUT", changed.bytes, { "if-match": '"' + hash(bytes) + '"' });
  assert.equal(updated.status, 200);
  assert.equal((await req(route, "PUT", bytes, { "if-match": hash(bytes) })).status, 409);
  const versions = await (await req(route + "?history=1")).json();
  assert.equal(versions.length, 1);
  assert.deepEqual(await getBytes(await req(route + "?version=" + versions[0].id)), bytes);
  let id = 0;
  const rpc = async (method, params) =>
    (await (await json("/mcp", "POST", { jsonrpc: "2.0", id: ++id, method, params })).json())
      .result;
  const tools = await rpc("tools/list", {});
  assert.equal(tools.tools.length, 4);
  const current = await rpc("tools/call", { name: "presentation.outline", arguments: { name } });
  assert.equal(current.structuredContent.slides[0].text[0], "体验评审");
  const changedAgain = await rpc("tools/call", {
    name: "presentation.replaceText",
    arguments: {
      name,
      search: "体验评审",
      replacement: "演示评审",
      revision: current.structuredContent.revision,
    },
  });
  assert.equal(changedAgain.structuredContent.count, 1);
  assert.equal((await json(route, "PATCH", { starred: true })).status, 200);
  assert.ok((await (await req("/api/library")).json()).files.find((f) => f.name === name).starred);
  assert.equal((await json(route, "PATCH", { name: "云端 (2).pptx" })).status, 409);
  assert.equal((await json(route, "PATCH", { name: "已定稿.pptx" })).status, 200);
  const newRoute = "/api/file/" + encodeURIComponent("已定稿.pptx");
  const before = await req(newRoute);
  const digest = before.headers.get("ETag");
  const saved = await getBytes(before);
  const removed = await (await req(newRoute, "DELETE", undefined, { "If-Match": digest })).json();
  assert.equal((await req(newRoute)).status, 404);
  assert.equal((await (await req("/api/trash")).json())[0].id, removed.id);
  assert.equal((await json("/api/restore", "POST", { id: removed.id })).status, 200);
  assert.deepEqual(await getBytes(await req(newRoute)), saved);
  assert.ok((await (await req(newRoute + "?history=1")).json()).length >= 1);
  const latest = await req(newRoute, "HEAD");
  assert.equal(await latest.text(), "");
  const restore = (await (await req(newRoute + "?history")).json()).at(-1);
  assert.equal(
    (
      await req(newRoute + "?restore=" + restore.id, "POST", undefined, {
        "If-Match": latest.headers.get("ETag"),
      })
    ).status,
    200,
  );
  assert.deepEqual(await getBytes(await req(newRoute)), bytes);
  assert.equal(
    (
      await req(newRoute + "?restore=" + restore.id, "POST", undefined, {
        "If-Match": latest.headers.get("ETag"),
      })
    ).status,
    409,
  );
  assert.equal((await req("/api/import?name=..%2Fescape.pptx", "POST", bytes)).status, 400);
});

test("a macro-enabled original can be edited independently as a regular PPTX on xym", async () => {
  const { editableOfficeCopy } = await import("../src/editable-copy.js");
  const plain = await newPresentation({ template: "progress" });
  const original = await JSZip.loadAsync(plain);
  const manifest = await part(original, "[Content_Types].xml");
  original.file(
    "[Content_Types].xml",
    manifest
      .replace(
        "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
        "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml",
      )
      .replace(
        "</Types>",
        '<Override PartName="/ppt/vbaProject.bin" ContentType="application/vnd.ms-office.vbaProject"/></Types>',
      ),
  );
  original.file("ppt/vbaProject.bin", Buffer.from([1, 2, 3, 4]));
  original.file(
    "ppt/_rels/presentation.xml.rels",
    (await part(original, "ppt/_rels/presentation.xml.rels")).replace(
      "</Relationships>",
      '<Relationship Id="rId88" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>',
    ),
  );
  original.file("customXml/item1.xml", "<keep/>");
  const archived = await original.generateAsync({ type: "nodebuffer" });
  const output = await editableOfficeCopy("项目进展.pptm", archived);
  const editable = await JSZip.loadAsync(output);
  assert.deepEqual(outline(output), outline(plain));
  assert.equal(editable.file("ppt/vbaProject.bin"), null);
  assert.doesNotMatch(await part(editable, "ppt/_rels/presentation.xml.rels"), /vbaProject/);
  assert.doesNotMatch(await part(editable, "[Content_Types].xml"), /macroEnabled|vbaProject/);
  assert.equal(await part(editable, "customXml/item1.xml"), "<keep/>");
  assert.deepEqual(
    await (await JSZip.loadAsync(archived)).file("ppt/vbaProject.bin").async("nodebuffer"),
    Buffer.from([1, 2, 3, 4]),
  );
});
