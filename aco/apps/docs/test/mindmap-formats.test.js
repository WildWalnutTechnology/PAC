import { test } from "node:test";
import assert from "node:assert/strict";
import { zipSync, unzipSync } from "fflate";
import { Window } from "happy-dom";
import { decodeText, fromOPML, toOPML } from "@t3tools/pac-mindmap/formats";
import { annotate, asRoot, child, getRoot, label } from "@t3tools/pac-mindmap/model";
import { fromXMind } from "@t3tools/pac-mindmap/xmind";
import { toXMind } from "@t3tools/pac-mindmap/xmind-output";

test("按 BOM 和 XML 声明读取旧中文文件，推断时提示核对，拒绝二进制和错误的声明", () => {
  const gb = Buffer.from("c4eab6c8bcc6bbae", "hex");
  const big5 = Buffer.from("a67eabd7ad70b565", "hex");
  const xml = (encoding, title) => Buffer.concat([
    Buffer.from(`<?xml version="1.0" encoding="${encoding}"?><title>`), title, Buffer.from("</title>"),
  ]);
  assert.match(decodeText(xml("gb2312", gb), true).text, /年度计划/);
  assert.match(decodeText(xml("Big5", big5), true).text, /年度計畫/);
  assert.match(decodeText(gb).warning, /GB18030/);
  assert.equal(decodeText(Buffer.from("\uFEFF年度计划", "utf16le")).text, "年度计划");
  assert.equal(decodeText(Buffer.from("\uFEFF年度计划", "utf16le").swap16()).text, "年度计划");
  assert.equal(decodeText(Buffer.from("年度计划")).warning, undefined);
  assert.throws(() => decodeText(xml("UTF-8", gb), true), /UTF-8/);
  assert.throws(() => decodeText(xml("unknown-codec", gb), true), /unknown-codec/);
  assert.throws(() => decodeText(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00])), /非文本/);
  assert.throws(() => decodeText(Uint8Array.of(0xff)), /文字编码/);
});

const picture = {
  src: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2P4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==",
  width: 96, height: 48,
};
const tree = () => {
  const project = child("产品 & 设计\n<主题>", [child("说明")]);
  const release = annotate(child("发布"), {
    link: "https://example.org/a?b=2&c=3", color: "#8844dd", size: 18, bold: true, italic: true, icon: "🎯",
    underline: true, highlight: "#ffff00", done: true, picture, description: "描述\nA & B",
    references: [{ id: "private-123", kind: "person", label: "私人引用" }],
  });
  const root = asRoot(child("整体计划", [project, release]), {
    rightNodeCount: 2, pacTheme: "forest", pacShape: "pill", branchShape: "polyline",
  });
  root.children[0].isCollapsed = true;
  root.children[0].pacRelations = [{ to: release.id, color: "#0088ff", label: '先完成 "A" < B', arrow: "both", line: "solid" }];
  root.children[1].pacRelations = [{ to: root.id, arrow: "none" }];
  return root;
};
function assertRestored(before, after) {
  assert.equal(getRoot({ children: [after] }), after);
  assert.notEqual(after.id, before.id);
  assert.equal(label(after), label(before));
  assert.deepEqual(after.children.map(label), before.children.map(label));
  assert.equal(after.children[0].isCollapsed, true);
  assert.equal(label(after.children[0].children[0]), "说明");
  for (const key of ["rightNodeCount", "branchShape", "pacTheme", "pacShape", "layout"]) {
    assert.equal(after[key], before[key]);
  }
  const { references, ...note } = before.children[1].pacNote;
  assert.deepEqual(after.children[1].pacNote, note);
  assert.notEqual(after.children[1].id, before.children[1].id);
  assert.deepEqual(after.children[0].pacRelations, [{ ...before.children[0].pacRelations[0], to: after.children[1].id }]);
  assert.deepEqual(after.children[1].pacRelations, [{ to: after.id, arrow: "none" }]);
}
test("OPML 支持多顶层、任务、备注和安全链接，往返保留图片和关联线，不接受外部身份", async (t) => {
  const win = new Window();
  t.after(() => win.happyDOM.close());
  const parse = (text) => fromOPML(text, new win.DOMParser());
  const root = tree();
  const value = toOPML(root);
  assert.ok(!value.includes("private-123") && !value.includes(root.id));
  assertRestored(root, parse(value));
  const many = parse(`<opml version="2.0"><head><title>工作清单</title></head><body>
    <outline text="第一阶段" _complete="true" _note="先核对" htmlUrl="https://example.org/t"/>
    <outline text="第二阶段" url="javascript:run()" pacStyle='{"references":[{"id":"x","label":"用户","kind":"person"}]}'/>
  </body></opml>`);
  assert.equal(label(many), "工作清单");
  assert.deepEqual(many.children[0].pacNote, { done: true, description: "先核对", link: "https://example.org/t" });
  assert.equal(many.children[1].pacNote, undefined);
  assert.throws(() => parse('<!DOCTYPE opml><opml><body><outline text="一"/></body></opml>'), /DTD/);
  assert.throws(() => parse(value.replace('pacId="1"', 'pacId="2"')), /重复/);
  assert.throws(() => parse(value.replace('pacId="1"', 'pacId="9"')), /目标主题/);
  assert.throws(() => parse('<opml><body>' + '<outline text="层">'.repeat(82) + "</outline>".repeat(82) + "</body></opml>"), /80 层/);
});

const pack = (sheets, resources = {}) => zipSync({ "content.json": Buffer.from(JSON.stringify(sheets)), ...resources });
test("XMind 工作簿包含清单和本地图片，属性、折叠、多行和跨主题关联线可恢复", async () => {
  const root = tree();
  const bytes = toXMind(root, zipSync);
  const files = unzipSync(bytes);
  const read = (name) => JSON.parse(Buffer.from(files[name]));
  const [sheet] = read("content.json");
  assert.equal(sheet.id, read("metadata.json").activeSheetId);
  assert.ok(!JSON.stringify(sheet).includes("private-123"));
  const release = sheet.rootTopic.children.attached[1];
  assert.equal(release.markers[0].markerId, "task-done");
  assert.equal(release.notes.plain.content, "描述\nA & B");
  const resource = release.image.src.slice(4);
  assert.ok(resource.endsWith(".png") && read("manifest.json")["file-entries"][resource]);
  assert.equal(Buffer.from(files[resource]).toString("base64"), picture.src.split(",")[1]);
  assert.equal(sheet.relationships[1].end2Id, sheet.rootTopic.id);
  const [back] = await fromXMind(bytes, unzipSync);
  assert.deepEqual(back.warnings, []);
  assertRestored(root, back.root);
  const [part] = await fromXMind(toXMind(asRoot(root.children[0]), zipSync), unzipSync);
  assert.equal(part.root.pacRelations, undefined);
});

test("XMind 多工作表独立重建主题标识，外部图片和无效链接不触发网络读取", async () => {
  const topic = { id: "a", title: "交付", labels: ["待确认"], href: "file:///tmp/test", image: { src: "https://invalid.test/remote.png" } };
  const main = { id: "r", title: "排期", structureClass: "org.xmind.ui.logic.left", children: { detached: [topic] } };
  const sheets = await fromXMind(pack([
    { title: "第一张", rootTopic: main, relationships: [{ end1Id: "r", end2Id: "a", title: "依赖" }] },
    { title: "第二张", rootTopic: { ...topic, image: { src: "xap:resources/../outside" } } },
  ]), unzipSync, async () => assert.fail("不应解码远端内容"));
  assert.deepEqual(sheets.map((s) => s.name), ["第一张", "第二张"]);
  assert.equal(sheets[0].root.layout, "left");
  assert.equal(sheets[0].root.pacRelations[0].to, sheets[0].root.children[0].id);
  assert.notEqual(sheets[0].root.children[0].id, sheets[1].root.id);
  assert.deepEqual(sheets[1].root.pacNote, { description: "标签：待确认" });
  assert.match(sheets[0].warnings.join(" "), /自由主题.*图片/);
});

test("XMind 8 XML 解析备注、旧版命名空间、图片、标记、关系及多个工作表", async (t) => {
  const win = new Window();
  t.after(() => win.happyDOM.close());
  const read = (content) => fromXMind(zipSync({
    "content.xml": Buffer.from(content), "resources/test.png": Buffer.from(picture.src.split(",")[1], "base64"),
  }), unzipSync, undefined, new win.DOMParser());
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
    <xmap-content xmlns="urn:xmind:xmap:xmlns:content:2.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:xhtml="http://www.w3.org/1999/xhtml">
    <sheet><title>旧版</title><topic id="r" structure-class="org.xmind.ui.logic.right">
    <title>路线图</title><children><topics type="attached">
    <topic id="a" branch="folded" xlink:href="https://example.org/">
    <title>原型</title><notes><plain>等待评审</plain></notes><marker-refs><marker-ref marker-id="task-done"/></marker-refs>
    <xhtml:img xhtml:src="xap:resources/test.png" svg:width="96" svg:height="48" xmlns:svg="http://www.w3.org/2000/svg"/>
    </topic></topics></children></topic>
    <relationships><relationship end1="a" end2="r"><title>先于</title></relationship></relationships></sheet>
    <sheet><title>第二张</title><topic id="r"><title>测试</title></topic></sheet>
    </xmap-content>`;
  const [one, two] = await read(xml);
  assert.equal(one.root.layout, "right");
  const topic = one.root.children[0];
  assert.equal(topic.isCollapsed, true);
  assert.equal(topic.pacNote.link, "https://example.org/");
  assert.equal(topic.pacNote.description, "等待评审");
  assert.equal(topic.pacNote.done, true);
  assert.deepEqual(topic.pacNote.picture, picture);
  assert.deepEqual(topic.pacRelations, [{ to: one.root.id, label: "先于" }]);
  assert.equal(label(two.root), "测试");
  const wide = Buffer.from("\uFEFF" + xml.replace("UTF-8", "UTF-16"), "utf16le");
  assert.equal(label((await read(wide))[0].root), "路线图");
  await assert.rejects(read("<!DOCTYPE xmap-content>" + xml), /DTD/);
});

test("损坏、过大或不完整的工作簿不能写入，先检查解压预算再读取内容", async () => {
  const read = (bytes) => fromXMind(bytes, unzipSync);
  for (const buffer of [new Uint8Array(0), zipSync({}), zipSync({ "content.json": Buffer.from("{") }), pack([{ title: "缺失主题" }])]) {
    await assert.rejects(read(buffer), /XMind/);
  }
  const topic = { id: "a", title: "主题" };
  await assert.rejects(read(pack([{ rootTopic: { ...topic, children: { attached: [topic] } } }])), /重复/);
  await assert.rejects(read(pack([{ rootTopic: { title: "大".repeat(4097) } }])), /过长/);
  await assert.rejects(read(pack([{ rootTopic: topic }], { "resources/a.png": new Uint8Array(10 * 1024 * 1024 + 1) })), /展开后过大/);
  const zip = Buffer.from(pack([{ rootTopic: topic }]));
  const directory = zip.indexOf(Buffer.from("504b0102", "hex"));
  zip.writeUInt32LE(0x7fffffff, directory + 24);
  await assert.rejects(read(zip), /展开后过大/);
});
