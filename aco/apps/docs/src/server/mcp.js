// MCP 工具定义（运行时给工具名加前缀，如 pac_docs_block_insert）。

import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createMcpServer, McpToolError } from "@t3tools/pac-app-sdk";
import { withAgent } from "./visitor.js";

const mindmapOps = {
  type: "array", minItems: 1, maxItems: 500, items: { type: "object" },
  description: "与 markdown 二选一。按 doc.read 的 mindmap.outline 主题 id 提交操作。update {id, patch:{text?, folded?, note?:{description,done,link,icon,bold,italic,underline,color,highlight,size}}}；addChild {parentId,text 或 outline,index?}；moveTopic {id,parentId,index?}；relate {id,targetId,label?,color?,line?,arrow?} 添加或更新关联线（line 为 solid 或 dashed，arrow 为 end、both 或 none）；unrelate {id,targetId} 移除关联线；delete {id}。每项的 op 为操作名。",
};

// 位图才收（SVG 可以带脚本，不收）；和 HTTP 上传一样按内容哈希命名。
const IMAGE_EXT = { "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp" };
export async function uploadImageAsset(assetsDir, { path, base64, mimeType, alt }) {
  // path 由 ACO 读成 base64 再转来。path 原样到这里，说明 ACO 版本还不支持。
  if (path && !base64) throw Object.assign(new McpToolError("当前 ACO 版本不能按路径传图，请先升级 ACO，或改传 base64 和 mimeType"), { code: "invalid_args" });
  const ext = IMAGE_EXT[String(mimeType ?? "").toLowerCase()];
  if (!ext) throw Object.assign(new McpToolError("只支持 png / jpeg / gif / webp 图片"), { code: "invalid_args" });
  const body = Buffer.from(String(base64 ?? "").replace(/^data:[^,]*,/, ""), "base64");
  if (!body.length) throw Object.assign(new McpToolError("图片内容为空"), { code: "invalid_args" });
  if (body.length > 10 * 1024 * 1024) throw Object.assign(new McpToolError("图片不能超过 10MB"), { code: "invalid_args" });
  const name = `${createHash("sha256").update(body).digest("hex").slice(0, 32)}${ext}`;
  await writeFile(join(assetsDir, name), body);
  const url = `api/assets/${name}`;
  return { url, size: body.length, markdown: `![${String(alt ?? "").replace(/[\[\]\n]/g, " ")}](${url})` };
}

const s = (v) => ({ type: "string", ...(v ?? {}) });
const idProp = (d) => s({ description: d });
const ro = { readOnlyHint: true, destructiveHint: false };
const wr = { readOnlyHint: false, destructiveHint: false };
const del = { readOnlyHint: false, destructiveHint: true };
const expectedRevision = s({ description: "doc.read 的正文 revision，Agent 写入必填" });
const expectedBlockRevision = s({ description: "原先读到的 blocks[].revision，核对目标块是否也发生了变化" });
const expectedCommentsRevision = s({ description: "doc.read 或 comment.list 的 commentsRevision，Agent 写入必填" });
const source = {
  type: "object",
  description: "可打开的来源引用。只传应用内对象 ID 和已读版本，不传链接或正文。",
  properties: {
    appId: { enum: ["pac.docs", "pac.sheets", "pac.calendar"] },
    id: s(), revision: { type: ["integer", "string"] }, sheetId: s(), range: s(),
  },
  required: ["appId", "id"],
  additionalProperties: false,
};

// 每个工具的 ctx.visitor 补上 agent（谁的 Harness 在写）
function attributed(tools) {
  return tools.map((tool) => ({
    ...tool,
    handler: (args, ctx) => tool.handler(args, { ...ctx, visitor: withAgent(ctx.visitor, ctx.req) }),
  }));
}

export function createDocsMcp(docs, manifest) {
  return createMcpServer({
    name: "pac.docs",
    version: manifest.version,
    permissions: manifest.permissions,
    // 10MB 的图片转成 base64 约 13.4MB。
    maxBodyBytes: 15 * 1024 * 1024,
    instructions: `云文档。文档由顶层内容块组成，每个块有稳定 id（doc.read 返回）。
工作流：doc.list/doc.search 找文档 → doc.read 读取块、版本和来源 → 按块 id 编辑。正文编辑及恢复必须带 expectedRevision，标题和来源更新带 expectedMetaRevision。修改后重读。发生 version_conflict 时用 block.preview 对照原块版本和候选内容，仅其他块变化时重读并重算；同一块变化先向人展示差异，不能换成最新版本盲重试。无法核对时仅用 doc.create 另存草稿。删除整份文档由用户操作。
markdown 扩展语法：高亮块 :::callout{emoji="💡" color="yellow"}\\n...\\n:::（color: yellow/orange/red/green/blue/purple/gray）；分栏 :::columns\\n::::column{width=\"1\"}\\n...\\n::::/column\\n（2–5 栏）\\n:::/columns；引用文档 [[doc:<id>]]；待办 - [ ] / - [x]；表格 GFM；合并单元格表格用原始 <table> HTML；行内公式 $E=mc^2$；公式块 $$\\n...\\n$$（LaTeX）；附件 [📎 文件名](api/assets/…)。
思维笔记：用 :::mindmap\\n# 中心主题\\n- 一级主题\\n  > 描述\\n  - [x] 已完成主题\\n::: 创建导图，:::mindnote 默认打开大纲。可在首行紧跟 {layout="standard" theme="forest"}。doc.read 的 mindmap.outline 提供可读主题、节点 id 和资料；更新原图用 block.preview / block.update 的 mindmapOps 来保留主题 id 和评论锚点。
afterBlockId 缺省 = 追加到文末，"start" = 插到开头。
选区：原样传入 range 和 expectedRevision，按 selection.spans 定位。用 doc.suggest_text 提交修订，由人确认。普通读取和导出只保留待审文字的原文，pendingTextSuggestions 标识含待审文字的块，请勿用整块更新覆盖。
任务：doc.read 传 tasksOnly=true 可只读任务列表。用户明确要求更改完成状态时，用 doc.set_task 传 taskId、done 和原 expectedRevision。
评论：从 comment.list 或 doc.read 读取 commentsRevision，写入时传 expectedCommentsRevision。comment.add 与 comment.resolve 还需要传 expectedRevision 核对正文锚点。
历史：history.list 拿 seq，history.restore 恢复（会先存当前版本）。doc.import/doc.export 支持 markdown 和 docx。
PAC 桌面联动：创建或编辑完文档后，调用 pac_desktop_open(appId="pac.docs", target="<docId>") 在对话右侧栏展示给用户，并在回复附上 Markdown 链接 [打开《标题》](pac-app:pac.docs?target=<docId>)。`,
    tools: attributed([
      {
        name: "doc.list",
        description: "列出文档（树状：id、标题、父级、子文档数、更新时间）。传 parentId 只看某一层。",
        inputSchema: { type: "object", properties: { parentId: s({ description: "父文档 id；缺省列全部" }) } },
        annotations: ro,
        handler: async ({ parentId }) => ({ docs: await docs.list(parentId) }),
      },
      {
        name: "doc.search",
        description: "搜索文档标题和正文，返回 blockId 和上下文片段。思维笔记还会返回主题 topicId，可传给 doc.read 的 mindmap 读取相应分支。",
        inputSchema: {
          type: "object",
          properties: {
            query: s({ description: "搜索词" }),
            limit: { type: "integer", description: "最多返回几条，默认 20" },
          },
          required: ["query"],
        },
        annotations: ro,
        handler: async ({ query, limit }) => docs.search(query, limit ?? 20),
      },
      {
        name: "doc.outline",
        description: "返回文档的标题大纲：[{blockId, level, text}]。",
        inputSchema: { type: "object", properties: { id: idProp("文档 id") }, required: ["id"] },
        annotations: ro,
        handler: async ({ id }) => ({ outline: await docs.outline(id) }),
      },
      {
        name: "doc.read",
        description: "按 offset/limit 读取顶层块 [{id, type, markdown, revision}] 和全文 revision、metaRevision、commentsRevision。传入文档选区 range 时必须带原 expectedRevision，仅返回选区文字 selection.text、同格式片段 selection.spans 和块标识。版本变化时请用户重新选择。",
        inputSchema: {
          type: "object",
          properties: {
            id: idProp("文档 id"),
            offset: { type: "integer" },
            limit: { type: "integer" },
            mindmap: {
              type: "object", additionalProperties: false,
              description: "仅读思维笔记的主题树和版本，跳过整图编码和图片数据。可先传 {depth:1} 查看各导图前两级，再传 {blockId,topicId} 读取某个分支。与 range、tasksOnly 互斥。",
              properties: {
                blockId: idProp("只读指定的导图块"), topicId: idProp("分支的主题 ID，需同时指定 blockId"),
                depth: { type: "integer", minimum: 0, maximum: 80, description: "0 只读当前主题，1 包括直接子主题。省略时取全部后代" },
              },
            },
            tasksOnly: { type: "boolean", description: "只返回正文任务 tasks（含嵌套子任务）和相关块标识，不返回其他段落。含 taskId、blockId、title、section、done、owner、due、pending。与选区和分页互斥。" },
            expectedRevision,
            range: {
              type: "object", description: "文档请求附带的选区位置，原样传入。与分页互斥。",
              properties: { from: { type: "integer" }, to: { type: "integer" } },
              required: ["from", "to"], additionalProperties: false,
            },
          },
          required: ["id"],
        },
        annotations: ro,
        handler: async (a) => docs.readDoc(a.id, a),
      },
      {
        name: "doc.suggest_text",
        description: "提交可逐条接受或拒绝的文字修订。先按选区 doc.read，原样使用 selection.spans 中 canSuggest 为 true 的 from、to 和 text（填入 original），replace 是单行纯文字，空串表示建议删除。一次最多 50 条，任一不符则全部不写。不要用直接替换代替修订。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"), expectedRevision,
            edits: {
              type: "array", minItems: 1, maxItems: 50,
              items: {
                type: "object",
                properties: {
                  from: { type: "integer" }, to: { type: "integer" },
                  original: s(), replace: s({ maxLength: 10000 }),
                },
                required: ["from", "to", "original", "replace"], additionalProperties: false,
              },
            },
          },
          required: ["docId", "expectedRevision", "edits"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.suggestText(a, ctx.visitor),
      },
      {
        name: "doc.set_task",
        description: "将一条正文任务标记为已完成或未完成，保留负责人、日期、子任务和文字格式。先用 doc.read({id, tasksOnly:true}) 核对 taskId 和 revision，不处理修订中的任务。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"), expectedRevision,
            taskId: idProp("tasks 中的 taskId，非顶层块 id"),
            done: { type: "boolean", description: "true 表示完成，false 表示重新打开" },
          },
          required: ["docId", "expectedRevision", "taskId", "done"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.setTask(a, ctx.visitor),
      },
      {
        name: "doc.create",
        description: "新建文档，可用 markdown 初始化内容。afterId 控制同级排序。",
        inputSchema: {
          type: "object",
          properties: {
            title: s(),
            parentId: s({ description: "父文档 id，缺省在根" }),
            markdown: s({ description: "初始内容（markdown）" }),
            source,
            afterId: s({ description: "排在这个同级文档之后" }),
          },
          required: ["title"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.create(a, ctx.visitor),
      },
      {
        name: "doc.update",
        description: "改标题或来源、移动父级、调整排序。Agent 必须带 expectedMetaRevision。",
        inputSchema: {
          type: "object",
          properties: {
            id: idProp("文档 id"),
            title: s(),
            source: { ...source, type: ["object", "null"], description: "新来源引用，null 清除" },
            expectedMetaRevision: s({ description: "doc.read 返回的 metaRevision" }),
            parentId: s({ description: "新父文档 id，null 移到根" }),
            order: { type: "number" },
            afterId: s(),
          },
          required: ["id"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.update(a, ctx.visitor),
      },
      {
        name: "doc.delete",
        description: "仅用户可删除文档及其所有子文档（不可恢复）。",
        inputSchema: { type: "object", properties: { id: idProp("文档 id") }, required: ["id"] },
        annotations: del,
        handler: async ({ id }, ctx) => docs.delete(id, ctx.visitor),
      },
      {
        name: "block.insert",
        description:
          "往文档里插入 markdown 内容（可以是多个块）。afterBlockId 缺省追加到文末，\"start\" 插到开头。返回新块 id。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            docId: idProp("文档 id"),
            markdown: s(),
            afterBlockId: s({ description: "在这个顶层块之后插入；\"start\"=开头；缺省=末尾" }),
          },
          required: ["docId", "markdown"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.blockInsert(a, ctx.visitor),
      },
      {
        name: "block.preview",
        description: "只读预览单块替换。返回当前块与候选 Markdown。ready 可按原版本提交，recompute 需重读重算，review 交给人核对，draft 仅另存草稿。",
        inputSchema: {
          type: "object",
          properties: { docId: idProp("文档 id"), blockId: idProp("目标块 id"), markdown: s(), mindmapOps, expectedRevision, expectedBlockRevision },
          required: ["docId", "blockId"],
        },
        annotations: ro,
        handler: async (a) => docs.blockPreview(a),
      },
      {
        name: "block.update",
        description: "替换一个顶层块的内容，或用 mindmapOps 局部编辑其中的思维导图。markdown 可以解析成多个块，会整体替换原块。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            expectedBlockRevision,
            docId: idProp("文档 id"),
            blockId: idProp("块 id"),
            markdown: s(),
            mindmapOps,
          },
          required: ["docId", "blockId"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.blockUpdate(a, ctx.visitor),
      },
      {
        name: "block.delete",
        description: "删除若干顶层块。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            docId: idProp("文档 id"),
            blockIds: { type: "array", items: s() },
          },
          required: ["docId", "blockIds"],
        },
        annotations: del,
        handler: async (a, ctx) => docs.blockDelete(a, ctx.visitor),
      },
      {
        name: "block.move",
        description: "把若干顶层块移到 afterBlockId 之后（保持相对顺序，\"start\"=开头）。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            docId: idProp("文档 id"),
            blockIds: { type: "array", items: s() },
            afterBlockId: s(),
          },
          required: ["docId", "blockIds", "afterBlockId"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.blockMove(a, ctx.visitor),
      },
      {
        name: "comment.list",
        description: "读取公开评论的锚点、引用、消息、表情及解决状态。指定 threadId 时只读该条讨论，可带正文和评论版本核对。私有评论不返回。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            includeResolved: { type: "boolean", description: "含已解决，默认 true" },
            threadId: idProp("只读取该条讨论"),
            expectedRevision, expectedCommentsRevision,
          },
          required: ["docId"],
        },
        annotations: ro,
        handler: async (a) => docs.commentList(a.docId, a.includeResolved ?? true, a),
      },
      {
        name: "comment.add",
        description:
          "在块上加评论。可用唯一的 quote 或 doc.read 的精确 range 标注原文，重复文字请用 range。指定 suggestionId 可讨论该块的待审修订。返回线程 id、正文及评论版本。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            blockId: idProp("块 id"),
            expectedRevision,
            expectedCommentsRevision,
            text: s({ description: "评论内容" }),
            quote: s({ description: "要标注的原文（可选）" }),
            range: {
              type: "object", description: "原版 ProseMirror 选区。起点必须在 blockId 内，需提供 expectedRevision。",
              properties: { from: { type: "integer" }, to: { type: "integer" } },
              required: ["from", "to"], additionalProperties: false,
            },
            suggestionId: idProp("修订 ID，不能与 range 同时指定"),
          },
          required: ["docId", "blockId", "text"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.commentAdd(a, ctx.visitor),
      },
      {
        name: "comment.reply",
        description: "在评论线程里回复。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            threadId: idProp("线程 id"),
            expectedCommentsRevision,
            text: s(),
          },
          required: ["docId", "threadId", "text"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.commentReply(a, ctx.visitor),
      },
      {
        name: "comment.resolve",
        description: "把评论线程标记为已解决/重新打开。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            threadId: idProp("线程 id"),
            expectedRevision,
            expectedCommentsRevision,
            resolved: { type: "boolean" },
          },
          required: ["docId", "threadId"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.commentResolve(a, ctx.visitor),
      },
      {
        name: "history.list",
        description: "列出文档的历史版本（时间、作者、原因）。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            limit: { type: "integer" },
          },
          required: ["docId"],
        },
        annotations: ro,
        handler: async (a) => ({ versions: await docs.historyList(a.docId, a.limit) }),
      },
      {
        name: "history.restore",
        description: "把文档恢复到某个历史版本（会先自动存一个当前版本）。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            docId: idProp("文档 id"),
            seq: { type: "integer", description: "版本序号" },
          },
          required: ["docId", "seq"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.historyRestore(a.docId, a.seq, ctx.visitor, a.expectedRevision),
      },
      {
        name: "doc.import",
        description:
          "导入成新文档：markdown 文本，或 docxBase64（Word 文件 base64）。标题/父级可选。",
        inputSchema: {
          type: "object",
          properties: {
            title: s(),
            parentId: s(),
            markdown: s(),
            docxBase64: s(),
          },
        },
        annotations: wr,
        handler: async (a, ctx) =>
          docs.importDoc(a, ctx.visitor),
      },
      {
        name: "asset.upload",
        description:
          "上传一张图片（png/jpeg/gif/webp，≤10MB）到文档库，返回可直接写进文档的 markdown（![alt](api/assets/…)）。" +
          "用于把生成或处理好的图片插入文档：先上传，再用 block.insert 写入返回的 markdown。" +
          "图片已存成文件时只传 path，不要把内容转成 base64，也不用压缩。",
        inputSchema: {
          type: "object",
          properties: {
            path: s({ description: "图片文件路径，绝对路径或相对用户主目录，必须在主目录内。临时目录里的图片先复制到主目录" }),
            base64: s({ description: "没有文件时才用：图片内容，base64（可带 data: 前缀），要和 mimeType 一起传" }),
            mimeType: s({ description: "配合 base64：image/png | image/jpeg | image/gif | image/webp" }),
            alt: s({ description: "图片说明" }),
          },
        },
        annotations: wr,
        handler: async (a) => uploadImageAsset(docs.store.assetsDir, a),
      },
      {
        name: "doc.export",
        description: "导出文档：markdown 文本，或 docx（base64 + 文件名）。",
        inputSchema: {
          type: "object",
          properties: {
            docId: idProp("文档 id"),
            format: s({ description: "markdown | docx" }),
          },
          required: ["docId", "format"],
        },
        annotations: ro,
        handler: async (a) => docs.exportDoc(a.docId, a.format),
      },
      {
        name: "doc.replace_text",
        description:
          "在文档（或指定块）里做纯文本查找替换，尽量保留原有格式。默认只替换第一处，all=true 全部替换。返回替换次数。",
        inputSchema: {
          type: "object",
          properties: {
            expectedRevision,
            docId: idProp("文档 id"),
            find: s(),
            replace: s(),
            all: { type: "boolean" },
            blockId: s({ description: "只在这个顶层块内替换" }),
          },
          required: ["docId", "find", "replace"],
        },
        annotations: wr,
        handler: async (a, ctx) => docs.replaceText(a, ctx.visitor),
      },
    ]),
  });
}
