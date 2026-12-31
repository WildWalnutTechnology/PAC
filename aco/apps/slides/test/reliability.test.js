import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import pptxgen from "pptxgenjs";
import { newPresentation } from "../src/templates.js";
import { preferLightEditor } from "../public/editor.js";
import {
  validateFile,
  outline,
  textView,
  editParagraphs,
} from "../src/pptx.js";
import { makeServer } from "../src/server.js";

test("narrow touch editors start in page view for editable OOXML presentations only", () => {
  for (const name of ["项目进度.pptx", "theme.potx", "Show.PPSX"]) {
    assert.equal(preferLightEditor(name, true), true);
    assert.equal(preferLightEditor(name, false), false);
  }
  for (const name of ["old.ppt", "show.pps", "macros.pptm", "notes.deckcraft", "not.pptx.old"]) {
    assert.equal(preferLightEditor(name, true), false);
  }
});

test("PowerPoint files with slide sections use the main presentation order", async () => {
  const zip = await JSZip.loadAsync(
    await newPresentation({ template: "proposal" }),
  );
  const file = "ppt/presentation.xml";
  const src = await zip.file(file).async("string");
  zip.file(
    file,
    src.replace(
      "</p:presentation>",
      '<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p14:section name="设计"><p14:sldIdLst><p14:sldId id="256"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>',
    ),
  );
  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  validateFile("分节.pptx", bytes);
  assert.equal(textView(bytes).length, outline(bytes).length);
  assert.ok(outline(bytes).length >= 2);
});

test("light editing preserves styled runs, table text, notes, unknown parts and real added shapes", async () => {
  const p = new pptxgen();
  const slide = p.addSlide();
  slide.addText(
    [
      { text: "Alpha ", options: { bold: true } },
      { text: "Beta", options: { italic: true } },
    ],
    { x: 0.5, y: 0.5, w: 3, h: 1 },
  );
  slide.addTable([["单价", "100"]], { x: 1, y: 3, w: 4, h: 1 });
  slide.addNotes("独立备注");
  p.addSlide();
  const original = await JSZip.loadAsync(
    await p.write({ outputType: "nodebuffer" }),
  );
  original.file("customXml/item1.xml", '<keep key="42"/>');
  const bytes = await original.generateAsync({ type: "nodebuffer" });
  const row = textView(bytes)[0].fields;
  const result = await editParagraphs(bytes, [
    { slide: 1, field: row.indexOf("Alpha Beta"), text: "Alpha Design Beta" },
    { slide: 1, field: row.indexOf("100"), text: "130" },
    { slide: 2, field: "new", text: "重新开始 & 新一页" },
  ]);
  const next = await JSZip.loadAsync(result);
  assert.deepEqual(
    textView(result).map((s) => s.fields),
    [["Alpha Design Beta", "单价", "130"], ["重新开始 & 新一页"]],
  );
  assert.match(
    await next.file("ppt/slides/slide1.xml").async("string"),
    /i="1"/,
  );
  assert.match(
    await next.file("ppt/slides/slide1.xml").async("string"),
    /b="1"/,
  );
  for (const n of [
    "customXml/item1.xml",
    "ppt/notesSlides/notesSlide1.xml",
    "ppt/slides/_rels/slide1.xml.rels",
  ])
    assert.equal(
      await next.file(n).async("string"),
      await original.file(n).async("string"),
    );
  await assert.rejects(
    editParagraphs(bytes, [{ slide: 1, field: -1, text: "a" }]),
    { status: 400 },
  );
});

test("ambiguous saves are idempotent, outside file opens reuse edited copies, and recovery keeps both versions", async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "slides-connection-"));
  const s = makeServer(join(temp, "files"), temp);
  s.listen(0, "127.0.0.1");
  await once(s, "listening");
  t.after(async () => {
    s.close();
    await once(s, "close");
    await rm(temp, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + s.address().port + "/";
  const name = "开会.pptx",
    url = "api/file/" + encodeURIComponent(name);
  const original = await newPresentation({ template: "progress" });
  const external =
    "api/import?" + new URLSearchParams({ name, source: "Downloads/" + name });
  const send = (suffix, opts) => fetch(base + suffix, opts);
  const imported = await (
    await send(external, { method: "POST", body: original })
  ).json();
  const key = randomUUID();
  const changes = [{ slide: 1, field: 0, text: "更改后的说明" }];
  const patch = () =>
    send(url + "?text", {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "If-Match": imported.revision,
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ changes }),
    });
  const first = await (await patch()).json();
  assert.equal(first.slides[0].fields[0], changes[0].text);
  assert.equal((await (await patch()).json()).revision, first.revision);
  assert.equal(
    (await (await send(external, { method: "POST", body: original })).json())
      .revision,
    first.revision,
  );
  assert.equal((await (await send("api/library")).json()).files.length, 1);
  const otherChanges = [{ slide: 1, field: 0, text: "另一窗口的修改" }];
  const forkOpts = {
    headers: {
      "Content-Type": "application/json",
      "If-Match": imported.revision,
      "Idempotency-Key": randomUUID(),
    },
    body: JSON.stringify({ changes: otherChanges }),
  };
  assert.equal(
    (await send(url + "?text", { ...forkOpts, method: "PATCH" })).status,
    409,
  );
  const copy = await (
    await send(url + "?textCopy", { ...forkOpts, method: "POST" })
  ).json();
  assert.equal(copy.name, "开会 (2).pptx");
  assert.equal(copy.slides[0].fields[0], "另一窗口的修改");
  assert.equal(
    (await (await send(url + "?text")).json()).slides[0].fields[0],
    changes[0].text,
  );
  const r1 = await (await send("api/recovery-key")).json(),
    r2 = await (await send("api/recovery-key")).json();
  assert.equal(r1.key, r2.key);
  assert.equal(Buffer.from(r1.key, "base64").length, 32);
});
