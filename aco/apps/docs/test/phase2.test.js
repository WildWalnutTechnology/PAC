// Phase 2：评论、历史版本、导入导出、搜索索引、agent-edit 事件。

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startLocalApp, stop } from "../../../app-sdk/test/local-app.js";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { HocuspocusProvider } from "@hocuspocus/provider";
import WebSocket from "ws";
import * as Y from "yjs";
import { yXmlFragmentToProseMirrorRootNode } from "y-prosemirror";
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel,
} from "docx";

import { schema } from "../src/shared/schema.js";
import { mentionIds } from "../src/shared/comments.js";

test("提及不会误选同名、相近姓名或邮件地址，删除文字后不再通知", () => {
  const users = [{ label: "林", id: "a" }, { label: "林晓", id: "b" }, { label: "林晓", id: "c" }, { label: "pac", id: "d" }];
  assert.deepEqual(mentionIds("请看 @林晓 和 team@pac.com", users), []);
  assert.deepEqual(mentionIds("请看 @林晓 和 @林，@林。", users, [users[2]]).sort(), ["a", "c"]);
  assert.deepEqual(mentionIds("请看", users, [users[2]]), []);
});

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let child, base, dataDir;

const startServer = (dir) => startLocalApp(root, dir);

const AGENT = { kind: "thread", id: "t-1", label: "测试线程" };

async function call(name, args, visitor = { kind: "user", id: "owner" }) {
  const headers = { "content-type": "application/json" };
  if (visitor)
    headers["x-pac-visitor"] = JSON.stringify(visitor).replace(
      /[\u0080-\uffff]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
  const res = await fetch(`${base}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  return (await res.json()).result;
}
const ok = (r) => {
  assert.ok(!r.isError, JSON.stringify(r.structuredContent));
  return r.structuredContent;
};

const rest = async (path, init) => {
  const res = await fetch(`${base}/${path}`, init);
  return res;
};

before(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "pac-docs2-"));
  const s = await startServer(dataDir);
  child = s.child;
  base = s.base;
});
after(async () => {
  await stop(child);
  await rm(dataDir, { recursive: true, force: true });
});

// ---------- 评论 ----------

test("按原始位置评论第二处同名词，重叠讨论分别解决，Agent 只读指定版本的单条讨论", async () => {
  const { id: docId } = ok(await call("doc.create", { markdown: "试点，试点计划" }));
  const { revision, blocks: [{ id: blockId }] } = ok(await call("doc.read", { id: docId }));
  const note = { docId, blockId, text: "建议调整" };
  const add = (opts) => call("comment.add", { ...note, ...opts });
  const range = { from: 4, to: 6 };
  assert.equal((await add({ quote: "试点" })).structuredContent.error, "invalid_args");
  assert.equal((await add({ range })).structuredContent.error, "version_required");
  const a = ok(await add({ range, expectedRevision: revision }));
  assert.equal(a.quote, "试点");
  assert.equal((await add({ range, expectedRevision: revision })).structuredContent.error, "version_conflict");
  const b = ok(await add({ range: { from: 4, to: 8 }, text: "新议题", expectedRevision: a.revision }));
  const focus = { docId, threadId: a.id, expectedRevision: b.revision, expectedCommentsRevision: b.commentsRevision };
  const { threads } = ok(await call("comment.list", focus, AGENT));
  assert.deepEqual(threads.map((t) => t.id), [a.id]);
  ok(await call("comment.reply", { ...focus, text: "已查看" }, AGENT));
  assert.equal((await call("comment.list", focus, AGENT)).structuredContent.error, "version_conflict");
  ok(await call("comment.resolve", { docId, threadId: a.id }));
  const { node } = await (await rest(`api/docs/${docId}/blocks/${blockId}`)).json();
  assert.equal(node.content[0].text, "试点，");
  assert.equal(node.content[1].text, "试点");
  assert.deepEqual(Object.fromEntries(node.content[1].marks.map((m) => [m.attrs.threadId, m.attrs.resolved])), {
    [a.id]: true, [b.id]: false,
  });
  assert.equal(node.content[2].marks[0].attrs.threadId, b.id);
});

test("修订讨论引用修订本身，不改正文，也不能对失效的建议新增讨论", async () => {
  const { id: docId } = ok(await call("doc.create", { markdown: "明天交付" }));
  const { revision, blocks: [{ id: blockId }] } = ok(await call("doc.read", { id: docId }));
  const saved = ok(await call("doc.suggest_text", {
    docId, expectedRevision: revision, edits: [{ from: 1, to: 3, original: "明天", replace: "周五" }],
  }));
  const note = { docId, blockId, text: "能否说明日期？", suggestionId: saved.suggestionIds[0] };
  const t = ok(await call("comment.add", note));
  assert.equal(t.revision, saved.revision);
  assert.equal(t.quote, "明天 → 周五");
  assert.equal(t.suggestionId, note.suggestionId);
  assert.equal((await call("comment.add", note)).structuredContent.error, "discussion_exists");
  ok(await call("block.update", { docId, blockId, markdown: "已落实" }));
  assert.equal((await call("comment.add", note)).structuredContent.error, "invalid_args");
  assert.equal(ok(await call("comment.list", { docId, threadId: t.id })).threads[0].quote, t.quote);
});

test("评论：带/不带引用、回复、解决、列表", async () => {
  const meta = ok(await call("doc.create", { title: "评", markdown: "第一段文字内容\n\n第二段完全不同" }));
  const read = ok(await call("doc.read", { id: meta.id }));
  const b1 = read.blocks[0].id;
  const b2 = read.blocks[1].id;

  const t1 = ok(await call("comment.add", { docId: meta.id, blockId: b1, text: "评论一", quote: "内容" }));
  assert.equal(t1.quote, "内容");
  assert.ok(t1.id);

  const t2 = ok(await call("comment.add", { docId: meta.id, blockId: b2, text: "整段评论" }));
  assert.equal(t2.quote, "第二段完全不同");

  await call("comment.reply", { docId: meta.id, threadId: t1.id, text: "回复你" });
  await call("comment.resolve", { docId: meta.id, threadId: t2.id });

  const open = ok(await call("comment.list", { docId: meta.id, includeResolved: false }));
  assert.equal(open.threads.length, 1);
  assert.equal(open.threads[0].id, t1.id);
  const all = ok(await call("comment.list", { docId: meta.id }));
  assert.equal(all.threads.length, 2);
  assert.equal(all.threads.find((t) => t.id === t1.id).messages.length, 2);
  assert.equal(all.threads.find((t) => t.id === t2.id).resolved, true);
});

test("评论 mark 写进正文且经得起其它块更新；在线客户端实时看到线程", async () => {
  const meta = ok(await call("doc.create", { title: "live", markdown: "锚点文字 ABC\n\n另一段" }));
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: `${base.replace(/^http/, "ws")}/collab`,
    name: meta.id,
    document: ydoc,
    WebSocketPolyfill: WebSocket,
  });
  try {
    await new Promise((res, rej) => {
      provider.on("synced", res);
      setTimeout(() => rej(new Error("no sync")), 5000);
    });
    const read = ok(await call("doc.read", { id: meta.id }));
    // 客户端实时看到新评论（ydoc map）
    const seen = new Promise((res) => {
      const map = ydoc.getMap("comments");
      const check = () => {
        const ts = [];
        map.forEach((v) => ts.push(v));
        if (ts.length > 0) {
          map.unobserve(check);
          res(ts);
        }
      };
      map.observe(check);
      check();
    });
    const t = ok(
      await call("comment.add", { docId: meta.id, blockId: read.blocks[0].id, text: "你好", quote: "ABC" }),
    );
    const threads = await seen;
    assert.equal(threads[0].id, t.id);

    // mark 在正文上
    const pm1 = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment("default"), schema());
    let found = false;
    pm1.descendants((n) => {
      if (n.isText && n.marks.some((m) => m.type.name === "comment")) found = true;
      return true;
    });
    assert.ok(found);

    // 更新另一个块后，评论 mark 还在
    await call("block.update", {
      docId: meta.id,
      blockId: read.blocks[1].id,
      markdown: "改过的第二段",
    });
    await new Promise((r) => setTimeout(r, 400));
    const pm2 = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment("default"), schema());
    let still = false;
    pm2.descendants((n) => {
      if (n.isText && n.marks.some((m) => m.type.name === "comment")) still = true;
      return true;
    });
    assert.ok(still);
    assert.ok(pm2.textContent.includes("改过的第二段"));
  } finally {
    provider.destroy();
    ydoc.destroy();
  }
});

// ---------- 历史 ----------

test("历史：agent 写在用户编辑后有快照+作者正确；diff；恢复实时生效", async () => {
  const meta = ok(await call("doc.create", { title: "历", markdown: "用户写的第一版" }));
  const read = ok(await call("doc.read", { id: meta.id }));

  // 连上一个"用户"客户端改一下（记录 user 作者）
  const ydoc = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: `${base.replace(/^http/, "ws")}/collab`,
    name: meta.id,
    document: ydoc,
    WebSocketPolyfill: WebSocket,
  });
  try {
    await new Promise((res, rej) => {
      provider.on("synced", res);
      setTimeout(() => rej(new Error("no sync")), 5000);
    });
    ydoc.getXmlFragment("default");
    // 用户插一段（直接改 Y 结构不方便，用本地事务加文本到首块尾——用 REST 改标题不算内容；
    // 用用户身份的 MCP 写入）
    await call("block.insert", { docId: meta.id, markdown: "用户追加" });
    // agent 写 → 应该出现 before(auto) + agent 两条
    await call(
      "block.insert",
      { docId: meta.id, markdown: "Agent 加的块", expectedRevision: ok(await call("doc.read", { id: meta.id })).revision },
      AGENT,
    );
    await new Promise((r) => setTimeout(r, 1200)); // 等落盘+快照
    let versions = ok(await call("history.list", { docId: meta.id })).versions;
    const agentVer = versions.find((v) => v.reason === "agent");
    assert.ok(agentVer, JSON.stringify(versions));
    assert.equal(agentVer.authors[0].kind, "thread");

    // 手动快照
    await rest(`api/docs/${meta.id}/history`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "里程碑" }),
    });
    versions = ok(await call("history.list", { docId: meta.id })).versions;
    const manual = versions.find((v) => v.reason === "manual");
    assert.equal(manual.name, "里程碑");

    // diff：里程碑版本 vs current。作者变化会触发 auto 快照，所以显式指定 from。
    await call("block.insert", { docId: meta.id, markdown: "差异块" });
    const d = await (
      await rest(`api/docs/${meta.id}/diff?from=${manual.seq}&against=current`)
    ).json();
    assert.ok(d.diff.some((x) => x.change === "added" && /差异块/.test(x.after ?? "")));

    // 恢复到 seq 1（第一版）：客户端实时变回
    const seq1 = versions[versions.length - 1].seq;
    const before = versions.length;
    ok(await call("history.restore", { docId: meta.id, seq: seq1, expectedRevision: ok(await call("doc.read", { id: meta.id })).revision }, AGENT));
    await new Promise((r) => setTimeout(r, 600));
    const pm = yXmlFragmentToProseMirrorRootNode(ydoc.getXmlFragment("default"), schema());
    assert.ok(pm.textContent.includes("用户写的第一版"));
    assert.ok(!pm.textContent.includes("差异块"));
    const afterVers = ok(await call("history.list", { docId: meta.id })).versions;
    assert.ok(afterVers.some((v) => v.reason === "before-restore"));
    assert.ok(afterVers.some((v) => v.reason === "restore"));
    // 评论 map 没有被恢复动过（不验证内容，只验证文档能正常读）
  } finally {
    provider.destroy();
    ydoc.destroy();
  }
});

test("a background edit and restore pin their actual revisions without a connected editor", async () => {
  const { id } = ok(await call("doc.create", { title: "异步报告", markdown: "原稿" }));
  const read = async () => ok(await call("doc.read", { id }));
  const history = async () => ok(await call("history.list", { docId: id })).versions;
  const snapshot = async (seq) => (await (await rest(`api/docs/${id}/history/${seq}`)).json()).doc;
  const before = await read();
  const edit = ok(await call("block.insert", { docId: id, markdown: "核对合计", expectedRevision: before.revision }, AGENT));
  const versions = await history();
  const agent = versions.find((version) => version.reason === "agent");
  assert.ok(agent);
  assert.match(JSON.stringify(await snapshot(agent.seq)), /核对合计/);
  const original = versions.at(-1);
  const restored = ok(await call("history.restore", { docId: id, seq: original.seq, expectedRevision: edit.revision }, AGENT));
  assert.equal(restored.revision, before.revision);
  assert.equal((await read()).revision, restored.revision);
  const record = (await history()).find((version) => version.reason === "restore");
  assert.deepEqual(await snapshot(record.seq), await snapshot(original.seq));
});

// ---------- 导入导出 ----------

test("导入 Markdown", async () => {
  const res = await rest(
    `api/import?format=md&title=${encodeURIComponent("导入MD")}`,
    { method: "POST", body: "# 导入标题\n\n正文 **粗体**" },
  );
  const meta = await res.json();
  const read = ok(await call("doc.read", { id: meta.id }));
  assert.equal(read.blocks[0].type, "heading");
  assert.match(read.blocks[1].markdown, /\*\*粗体\*\*/);
});

test("导入 DOCX（含标题/加粗/列表）+ 导出 docx 可再导入", async () => {
  // 在测试里造一个 docx
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("DOCX大标题")] }),
          new Paragraph({ children: [new TextRun("普通文字"), new TextRun({ text: "加粗词", bold: true })] }),
          new Paragraph({ bullet: { level: 0 }, children: [new TextRun("列表项一")] }),
        ],
      },
    ],
  });
  const buf = await Packer.toBuffer(doc);
  const meta = ok(
    await call("doc.import", { docxBase64: buf.toString("base64"), title: "DOCX导入" }),
  );
  const read = ok(await call("doc.read", { id: meta.id }));
  const types = read.blocks.map((b) => b.type);
  assert.ok(types.includes("heading"), JSON.stringify(types));
  assert.ok(read.blocks.some((b) => b.markdown.includes("加粗词")));

  // 导出 markdown
  const ex = ok(await call("doc.export", { docId: meta.id, format: "markdown" }));
  assert.match(ex.markdown, /DOCX大标题/);

  // 导出 docx → unzip 验证 + 再导入
  const exd = ok(await call("doc.export", { docId: meta.id, format: "docx" }));
  const bytes = Buffer.from(exd.base64, "base64");
  assert.ok(bytes.length > 1000);
  // docx 是 zip，word/document.xml 里应该有标题文字
  const zip = await readFileFromZip(bytes, "word/document.xml");
  assert.ok(zip.includes("DOCX大标题"));
  const re = ok(await call("doc.import", { docxBase64: exd.base64, title: "回导" }));
  const reread = ok(await call("doc.read", { id: re.id }));
  assert.ok(reread.blocks.some((b) => b.markdown.includes("DOCX大标题")));
});

async function readFileFromZip(buf, name) {
  // 最小 zip 读取：找 local file header / central directory
  // EOCD
  let eocd = -1;
  for (let i = buf.length - 22; i >= 0; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd > 0, "no EOCD");
  const count = buf.readUInt16LE(eocd + 10);
  let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const method = buf.readUInt16LE(off + 10);
    const csize = buf.readUInt32LE(off + 20);
    const localOff = buf.readUInt32LE(off + 42);
    const fname = buf.subarray(off + 46, off + 46 + nameLen).toString();
    off += 46 + nameLen + extraLen + commentLen;
    if (fname !== name) continue;
    const ln = buf.readUInt16LE(localOff + 26);
    const le = buf.readUInt16LE(localOff + 28);
    const data = buf.subarray(localOff + 30 + ln + le, localOff + 30 + ln + le + csize);
    if (method === 0) return data.toString();
    const { inflateRawSync } = await import("node:zlib");
    return inflateRawSync(data).toString();
  }
  throw new Error(`${name} not in zip`);
}

// ---------- 搜索索引 & agent-edit 事件 ----------

test("搜索索引随编辑/删除刷新；agent-edit SSE 事件", async () => {
  const meta = ok(await call("doc.create", { title: "索", markdown: "独有的关键词 pineapple" }));
  let hits = ok(await call("doc.search", { query: "pineapple" })).hits;
  assert.ok(hits.some((h) => h.docId === meta.id));

  // SSE 监听 agent-edit
  const ctl = new AbortController();
  const esRes = await fetch(`${base}/api/events`, { signal: ctl.signal });
  const gotEvent = new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error("no agent-edit event")), 5000);
    const reader = esRes.body.getReader();
    const dec = new TextDecoder();
    let buf = "", ev = "", data = "";
    (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value);
        for (const line of buf.split("\n")) {
          if (line.startsWith("event:")) ev = line.slice(6).trim();
          if (line.startsWith("data:")) data += line.slice(5).trim();
          if (line === "" && ev && data) {
            if (ev === "agent-edit") { clearTimeout(t); res(JSON.parse(data)); return; }
            ev = ""; data = "";
          }
        }
        buf = buf.split("\n").pop();
      }
    })();
  });
  const read = ok(await call("doc.read", { id: meta.id }));
  await call(
    "block.insert",
    { docId: meta.id, markdown: "第二个关键词 banana", afterBlockId: read.blocks[0].id, expectedRevision: read.revision },
    AGENT,
  );
  const ev = await gotEvent;
  assert.equal(ev.docId, meta.id);
  assert.equal(ev.visitor.id, "t-1");
  assert.ok(Array.isArray(ev.blockIds));
  ctl.abort();

  // 等索引脏标记重建后搜新词
  await new Promise((r) => setTimeout(r, 300));
  hits = ok(await call("doc.search", { query: "banana" })).hits;
  assert.ok(hits.some((h) => h.docId === meta.id));

  // 删除后搜不到
  await call("doc.delete", { id: meta.id });
  hits = ok(await call("doc.search", { query: "pineapple" })).hits;
  assert.ok(!hits.some((h) => h.docId === meta.id));
});

// ---------- markdown 里评论 mark 泄漏 ----------

test("评论 mark 不出现在 markdown 导出里", async () => {
  const meta = ok(await call("doc.create", { title: "泄", markdown: "一段普通文字" }));
  const read = ok(await call("doc.read", { id: meta.id }));
  await call("comment.add", { docId: meta.id, blockId: read.blocks[0].id, text: "x" });
  const md = ok(await call("doc.export", { docId: meta.id, format: "markdown" })).markdown;
  assert.equal(md.trim(), "一段普通文字");
});
