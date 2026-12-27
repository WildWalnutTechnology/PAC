// 画板 (pac.board): a PAC desktop app. One process serves the Drawnix web UI,
// a small JSON API for that UI, live updates over SSE, /healthz and the MCP
// endpoint. Each board is a JSON file under $PAC_DATA_DIR/boards.

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import {
  createMcpServer,
  readJsonBody,
  readVisitor,
  sendJson,
  VersionedStore,
} from "@t3tools/pac-app-sdk";

import {
  applyOps,
  summarizeBoard,
} from "../shared/ops.js";
import {
  bindArrowBetween,
  makeArrowLine,
  makeGeometry,
  makeMindMap,
  mindTreeExtent,
  layoutFlow,
  nextPlacement,
  translateElements,
  SHAPES,
  ARROW_SHAPES,
} from "../shared/elements.js";
import { limits } from "@t3tools/pac-mindmap/attributes";
import { toFreeMind, toMarkdown, toOPML } from "@t3tools/pac-mindmap/serialize";
import { checkMindQuery, isMindRoot, outlineSummary } from "@t3tools/pac-mindmap/edits";
import { badInput, editableTopics } from "@t3tools/pac-mindmap/tree";
import { parseMarkdown } from "../shared/markdown.js";
import { applyMindPatch } from "../shared/mindPatch.js";
import { mindComments } from "./mind-comments.js";
import { mindPresence } from "./mind-presence.js";
import { boardSearch } from "./board-search.js";
import { renderBoardSvg } from "../shared/svg.js";

const here = dirname(fileURLToPath(import.meta.url));
const DIST_DIR = join(here, "..", "..", "dist");
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.PAC_DATA_DIR ?? "/data";
const VERSION = JSON.parse(await readFile(join(here, "../../pac-app.json"), "utf8")).version;
const EXPORT_TIMEOUT_MS = 15_000;

const store = await new VersionedStore(join(DATA_DIR, "boards")).init();
const comments = await mindComments(DATA_DIR, getBoard);

// ------------------------------------------------------------- SSE viewers

const presence = mindPresence();
const sseClients = new Set(); // {res, boardId}
setInterval(() => {
  for (const c of sseClients) c.res.write(": ping\n\n");
}, 25_000).unref();

function ssePublish(event, data) {
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of sseClients) c.res.write(frame);
}

const changedSummary = (doc) => ({ id: doc.id, title: doc.title, version: doc.version, updatedBy: doc.updatedBy });

const pendingExports = new Map(); // requestId -> {boardId, resolve, timer}

function requestBrowserExport(boardId, format) {
  const viewers = [...sseClients].filter((c) => c.boardId === boardId);
  if (!viewers.length) return null;
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pendingExports.delete(requestId);
      resolve(null);
    }, EXPORT_TIMEOUT_MS);
    timer.unref?.();
    pendingExports.set(requestId, { boardId, resolve, timer });
    const frame = `event: export-request\ndata: ${JSON.stringify({ requestId, format })}\n\n`;
    for (const v of viewers) v.res.write(frame);
  });
}

// ---------------------------------------------------------------- model

function notFound(message) {
  return Object.assign(new Error(message), { status: 404, code: "not_found" });
}

const boardMetadata = (d) => ({
  id: d.id, title: d.title, version: d.version,
  elementCount: (d.children ?? []).length,
  updatedAt: d.updatedAt, updatedBy: d.updatedBy,
});
const library = boardSearch(() => store.list(), boardMetadata);
async function listBoards(query = "") {
  const q = String(query ?? "").trim();
  const all = q ? await library.search(q) : (await store.list()).map(boardMetadata);
  all.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return all;
}

async function getBoard(id) {
  const doc = await store.read(String(id));
  if (!doc) throw notFound(`没有这块画板：${id}`);
  return doc;
}

async function resolveBoardId(id) {
  if (id) return String(id);
  const [latest] = await listBoards();
  if (!latest) throw notFound("还没有画板");
  return latest.id;
}

function who(visitor) {
  return visitor ? { kind: visitor.kind, id: visitor.id, label: visitor.label } : undefined;
}

function requireVersion(expectedVersion) {
  if (typeof expectedVersion !== "number" || !Number.isInteger(expectedVersion))
    throw Object.assign(new Error("缺少 expectedVersion（整数，来自上次读到的 version）"), {
      status: 400, code: "bad_request",
    });
}

async function commitBoard(id, expectedVersion, update, visitor) {
  requireVersion(expectedVersion);
  const doc = await store.write(String(id), expectedVersion, (current) => {
    if (!current) throw notFound(`没有这块画板：${id}`);
    const { version, updatedAt, updatedBy, ...board } = current;
    return update(board);
  }, { updatedBy: who(visitor) });
  library.invalidate();
  ssePublish("board-changed", changedSummary(doc));
  ssePublish("boards-changed", changedSummary(doc));
  return doc;
}

async function createBoard({ title, children = [], visitor }) {
  const id = randomUUID().slice(0, 8);
  const doc = await store.write(id, 0, () => ({
    id, title: title || "未命名画板", children,
  }), { updatedBy: who(visitor) });
  library.invalidate();
  ssePublish("boards-changed", changedSummary(doc));
  return doc;
}

function boardFromMarkdown(title, markdown, { layout, theme, line, shape, view = "map" } = {}) {
  const outline = parseMarkdown(markdown);
  if (title) outline.text = title;
  return [makeMindMap({ root: outline, x: 80, y: 80, layout, theme, line, shape, view })];
}

function hasNote(item) {
  return !!item.pacNote || !!item.pacRelations?.length || item.children.some(hasNote);
}

// ---------------------------------------------------------------- MCP tools

const boardIdProp = { type: "string", description: "画板 ID（board.list 里的 id）" };
const versionProp = { type: "integer", description: "上次读到的版本号 version" };
const elementIdProp = { type: "string", description: "元素 id（board.read 里每个元素的 id）" };

const boardLink = (id) => `pac-app:pac.board?target=${id}`;
const topicLink = (boardId, rootId, topicId) => boardLink(encodeURIComponent(boardId + "#mind-" + rootId + "." + topicId));

function writeResult(doc, extra = {}) {
  return { boardId: doc.id, title: doc.title, version: doc.version, link: boardLink(doc.id), ...extra };
}

async function write(args, mutate, visitor) {
  if (!args.boardId) throw Object.assign(new Error("缺少 boardId"), { status: 400 });
  const doc = await commitBoard(args.boardId, args.expectedVersion, mutate, visitor);
  return { doc };
}

const mindStyle = {
  layout: { type: "string", enum: ["standard", "left", "right", "downward"], description: "左右、向左、向右或向下展开" },
  theme: { type: "string", enum: ["colorful", "ocean", "forest", "dusk", "ink"] },
  shape: { type: "string", enum: ["round", "pill", "line"] },
  line: { type: "string", enum: ["bight", "polyline"] },
  view: { type: "string", enum: ["map", "outline"], description: "单张导图打开时默认用导图或大纲视图" },
};

const outlineItemSchema = {
  type: "object",
  properties: {
    text: { type: "string" },
    folded: { type: "boolean" },
    note: { type: "object", description: "description、done、link、icon、bold、italic、underline、size、color、highlight、picture" },
    children: { type: "array", items: { type: "object" }, description: "每一层都可带 text / folded / note / children" },
  },
  required: ["text"],
};

const mcp = createMcpServer({
  name: "pac.board",
  version: VERSION,
  instructions:
    "画板应用（白板/流程图/思维导图）。先 board.list 或 board.read 拿到 boardId 和 version；每次写入都带 expectedVersion，版本不一致会返回 version_conflict 和最新内容，重读后再提交。多个操作用 board.apply 一次提交（全成功或全部不生效）。画流程图用 flow.add（自动布局+连线），思维导图用 mindmap.add（markdown 或 outline），单个图形用 shape.add，绑定两个元素的箭头用 arrow.add。导出图片用 board.export。When you finish drawing on a board, open it for the user: call pac_desktop_open {appId:\"pac.board\", target:<boardId>} (or pac_app_open) and put the result link in your reply as Markdown, e.g. [打开画板《标题》](pac-app:pac.board?target=<boardId>).",
  tools: [
    {
      name: "board.list",
      description: "列出画板（ID、标题、版本、元素数、最近修改）。可按画板名或导图主题和描述搜索，每块画板返回首个匹配主题的定位信息。",
      inputSchema: { type: "object", properties: { query: { type: "string", description: "搜索画板名、主题标题或描述" } } },
      annotations: { readOnlyHint: true },
      handler: async ({ query }) => ({
        boards: (await listBoards(query)).map((b) => ({
          ...b, link: b.match ? topicLink(b.id, b.match.rootId, b.match.topicId) : boardLink(b.id),
        })),
      }),
    },
    {
      name: "board.create",
      description: "新建一块画板。markdown 可选：给了就先放一张思维导图进去。",
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string" },
          markdown: { type: "string", description: "思维笔记支持 # 标题、缩进列表、- [x] 已完成主题和缩进的 > 描述" },
          ...mindStyle,
        },
        required: ["title"],
      },
      handler: async (args, { visitor }) => {
        const children = args.markdown ? boardFromMarkdown(args.title, args.markdown, args) : [];
        const doc = await createBoard({ title: args.title, children, visitor });
        return writeResult(doc, { title: doc.title });
      },
    },
    {
      name: "board.read",
      description:
        "读一块画板。默认返回元素摘要、思维导图的缩进大纲和关联线 relations。用 mindmap:{} 返回结构化导图，mindmap:{depth:1} 只读导图前两级，用 mindmap:{topicId} 只读选中的分支。full=true 返回原始元素 JSON。省略 boardId 读最近修改的画板。",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          full: { type: "boolean", description: "返回原始 Plait 元素数组" },
          mindmap: {
            type: "object", additionalProperties: false,
            properties: { topicId: elementIdProp, depth: { type: "integer", minimum: 0, maximum: 80 } },
          },
        },
      },
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const doc = await getBoard(await resolveBoardId(args.boardId));
        if (args.mindmap !== undefined) {
          if (args.full) badInput("mindmap 和 full 不能同时使用");
          checkMindQuery(args.mindmap);
          const elements = [];
          for (const root of (doc.children ?? []).filter(isMindRoot)) {
            const mindmap = outlineSummary(root, args.mindmap);
            if (mindmap) elements.push({
              id: root.id, type: root.type, mindmap, mindLink: topicLink(doc.id, root.id, mindmap.outline.id),
            });
          }
          if (args.mindmap.topicId && !elements.length) badInput("没有找到指定的主题");
          return writeResult(doc, { elements, elementCount: elements.length });
        }
        if (args.full) {
          return { boardId: doc.id, title: doc.title, version: doc.version, updatedBy: doc.updatedBy, link: boardLink(doc.id), children: doc.children ?? [] };
        }
        return { ...summarizeBoard(doc), title: doc.title, link: boardLink(doc.id) };
      },
    },
    {
      name: "board.rename",
      description: "改画板标题。",
      inputSchema: {
        type: "object",
        properties: { boardId: boardIdProp, title: { type: "string" }, expectedVersion: versionProp },
        required: ["boardId", "title", "expectedVersion"],
      },
      handler: async (args, { visitor }) => {
        const { doc } = await write(args, (b) => ({ ...b, title: args.title }), visitor);
        return writeResult(doc, { title: doc.title });
      },
    },
    {
      name: "board.delete",
      description: "删除一块画板。",
      inputSchema: {
        type: "object",
        properties: { boardId: boardIdProp, expectedVersion: versionProp },
        required: ["boardId", "expectedVersion"],
      },
      handler: async (args) => {
        const doc = await getBoard(args.boardId);
        if (args.expectedVersion !== doc.version) {
          throw Object.assign(new Error(`版本不一致：期望 ${args.expectedVersion}，最新 ${doc.version}`), {
            code: "version_conflict", status: 409,
          });
        }
        await store.remove(doc.id, args.expectedVersion);
        library.invalidate();
        await comments.remove(doc.id);
        ssePublish("board-deleted", { id: doc.id });
        ssePublish("boards-changed", changedSummary(doc));
        return { boardId: doc.id, deleted: true };
      },
    },
    {
      name: "board.apply",
      description:
        "对画板提交一批操作（全成功或全部不生效）。ops：add {element}（原始 Plait 元素，带 id/type）、update {id, patch}（浅合并进元素；patch.text 直接改文字——导图节点改 topic）、delete {id}（导图子节点也能删；顶层元素连同绑定的箭头一起删）、move {id, dx, dy}、addChild {parentId, text 或 outline {text,children[]}, index?}（往思维导图节点下加子节点，id 在 board.read 的大纲里）、moveTopic {id, parentId, index?}（移动整个分支）、relate {id,targetId,label?,color?,line?,arrow?} 添加或更新关联线（line 为 solid 或 dashed，arrow 为 end、both 或 none）、unrelate {id,targetId} 删除关联线。导图 update 可传 patch.folded 和 patch.note {description,done,link,icon,bold,italic,underline,size,color,highlight,picture}，字段填 null 清除，颜色用 #RRGGBB。 When done, call pac_app_open {appId:\"pac.board\", target:<boardId>} so the board opens beside the conversation, and put the returned `link` in your reply as Markdown, e.g. [Open board](pac-app:pac.board?target=<id>).",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          expectedVersion: versionProp,
          ops: { type: "array", items: { type: "object" } },
        },
        required: ["boardId", "expectedVersion", "ops"],
      },
      handler: async (args, { visitor }) => {
        let results;
        const { doc } = await write(args, (b) => {
          const applied = applyOps(b.children ?? [], args.ops);
          results = applied.results;
          return { ...b, children: applied.children };
        }, visitor);
        return writeResult(doc, { results, elementCount: doc.children.length });
      },
    },
    {
      name: "shape.add",
      description:
        "加一个图形。shape：rectangle、roundRectangle、ellipse、diamond、parallelogram、triangle、text 等 Plait 图形；text 可选（写在图形里，居中）。返回新元素 id。 When done, call pac_app_open {appId:\"pac.board\", target:<boardId>} so the board opens beside the conversation, and put the returned `link` in your reply as Markdown, e.g. [Open board](pac-app:pac.board?target=<id>).",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          expectedVersion: versionProp,
          shape: { type: "string", enum: [...SHAPES] },
          x: { type: "number" }, y: { type: "number", description: "省略时自动放到已有内容右侧" },
          width: { type: "number" }, height: { type: "number" },
          text: { type: "string" },
          fill: { type: "string", description: "填充色，如 #e7f5ff" },
          stroke: { type: "string", description: "描边色，如 #1e1e1e" },
        },
        required: ["boardId", "expectedVersion", "shape"],
      },
      handler: async (args, { visitor }) => {
        const el = makeGeometry({
          shape: args.shape, x: args.x ?? 0, y: args.y ?? 0,
          width: args.width, height: args.height,
          text: args.text, fill: args.fill, stroke: args.stroke,
        });
        const { doc } = await write(args, (b) => {
          if (args.x == null && args.y == null) {
            const p = nextPlacement(b.children);
            translateElements([el], p.x, p.y);
          }
          return { ...b, children: [...(b.children ?? []), el] };
        }, visitor);
        return writeResult(doc, { elementId: el.id });
      },
    },
    {
      name: "arrow.add",
      description:
        "在两个元素之间画一条绑定箭头（元素移动时箭头跟着走）。from/to 是元素 id；style：straight|elbow|curve（默认 elbow）；endArrow 控制目标端箭头样式（默认 arrow，none 去掉）。 When done, call pac_app_open {appId:\"pac.board\", target:<boardId>} so the board opens beside the conversation, and put the returned `link` in your reply as Markdown, e.g. [Open board](pac-app:pac.board?target=<id>).",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          expectedVersion: versionProp,
          from: elementIdProp, to: elementIdProp,
          text: { type: "string" },
          style: { type: "string", enum: [...ARROW_SHAPES] },
          endArrow: { type: "string", description: "目标端箭头：arrow/none/solid-triangle 等" },
        },
        required: ["boardId", "expectedVersion", "from", "to"],
      },
      handler: async (args, { visitor }) => {
        let line;
        const { doc } = await write(args, (b) => {
          const children = b.children ?? [];
          const source = children.find((e) => e.id === args.from);
          const target = children.find((e) => e.id === args.to);
          if (!source) throw Object.assign(new Error(`没有这个元素：${args.from}`), { status: 400 });
          if (!target) throw Object.assign(new Error(`没有这个元素：${args.to}`), { status: 400 });
          line = bindArrowBetween(source, target, { shape: args.style ?? "elbow", text: args.text });
          if (args.endArrow != null) line.target.marker = args.endArrow;
          return { ...b, children: [...children, line] };
        }, visitor);
        return writeResult(doc, { elementId: line.id });
      },
    },
    {
      name: "flow.add",
      description:
        "一次画一个流程图：nodes [{key, text, shape?}]，edges [{from, to, text?, style?}]，direction TB（上到下）或 LR（左到右）。自动分层布局，节点间用绑定箭头连好。返回 key→元素 id 的映射。 When done, call pac_app_open {appId:\"pac.board\", target:<boardId>} so the board opens beside the conversation, and put the returned `link` in your reply as Markdown, e.g. [Open board](pac-app:pac.board?target=<id>).",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          expectedVersion: versionProp,
          nodes: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string" }, text: { type: "string" },
                shape: { type: "string" }, fill: { type: "string" }, stroke: { type: "string" },
                width: { type: "number" }, height: { type: "number" },
              },
              required: ["key", "text"],
            },
          },
          edges: {
            type: "array",
            items: {
              type: "object",
              properties: {
                from: { type: "string" }, to: { type: "string" },
                text: { type: "string" }, style: { type: "string", enum: [...ARROW_SHAPES] },
              },
              required: ["from", "to"],
            },
          },
          direction: { type: "string", enum: ["TB", "LR"] },
          x: { type: "number" }, y: { type: "number" },
        },
        required: ["boardId", "expectedVersion", "nodes", "edges", "direction"],
      },
      handler: async (args, { visitor }) => {
        const { elements, keyMap } = layoutFlow({
          nodes: args.nodes, edges: args.edges ?? [],
          direction: args.direction, x: args.x ?? 0, y: args.y ?? 0,
        });
        const { doc } = await write(args, (b) => {
          if (args.x == null && args.y == null) {
            const p = nextPlacement(b.children);
            translateElements(elements, p.x, p.y);
          }
          return { ...b, children: [...(b.children ?? []), ...elements] };
        }, visitor);
        return writeResult(doc, { keyMap, elementIds: elements.map((e) => e.id) });
      },
    },
    {
      name: "mindmap.add",
      description:
        "加一张思维导图。给 markdown（# 标题、缩进的 - 列表、- [x] 任务、缩进的 > 描述）或 outline（{text, note?, folded?, children[]} 嵌套）。x/y 是根节点左上角位置。返回导图根元素 id。 When done, call pac_app_open {appId:\"pac.board\", target:<boardId>} so the board opens beside the conversation, and put the returned `link` in your reply as Markdown, e.g. [Open board](pac-app:pac.board?target=<id>).",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          expectedVersion: versionProp,
          markdown: { type: "string" },
          outline: outlineItemSchema,
          ...mindStyle,
          x: { type: "number" }, y: { type: "number" },
        },
        required: ["boardId", "expectedVersion"],
      },
      handler: async (args, { visitor }) => {
        const root = args.markdown ? parseMarkdown(args.markdown)
          : args.outline ? args.outline
          : { text: "中心主题", children: [] };
        const { layout, theme, line, shape, view = "map" } = args;
        const el = makeMindMap({ root, layout, theme, line, shape, view, x: args.x ?? 0, y: args.y ?? 0 });
        const { doc } = await write(args, (b) => {
          if (args.x == null && args.y == null) {
            const p = nextPlacement(b.children);
            const extent = mindTreeExtent(el);
            translateElements([el], p.x - extent.x, p.y - extent.y);
          }
          return { ...b, children: [...(b.children ?? []), el] };
        }, visitor);
        return writeResult(doc, {
          elementId: el.id, mindLink: topicLink(doc.id, el.id, el.id),
        });
      },
    },
    {
      name: "board.export",
      description:
        "导出整张画板的 png（默认）或 svg。传入思维导图根节点的 elementId 可单独导出这张图。格式 mm（FreeMind）、opml、md（Markdown）返回导图文本，xmind 返回 Base64 编码的工作簿，有多张导图时需指定 elementId。",
      inputSchema: {
        type: "object",
        properties: {
          boardId: boardIdProp,
          format: { type: "string", enum: ["png", "svg", "mm", "md", "opml", "xmind"] },
          elementId: { type: "string", description: "只导出指定思维导图时，填 board.read 返回的导图根节点 id" },
        },
        required: ["boardId"],
      },
      annotations: { readOnlyHint: true },
      handler: async (args) => {
        const doc = await getBoard(await resolveBoardId(args.boardId));
        const children = doc.children ?? [];
        const maps = children.filter(isMindRoot);
        const selected = args.elementId !== undefined ? maps.find((el) => el.id === args.elementId) : null;
        if (args.elementId !== undefined && !selected) badInput("没有找到指定的思维导图");
        if (["mm", "md", "opml", "xmind"].includes(args.format)) {
          const root = selected ?? (maps.length === 1 && maps[0]);
          if (!root) badInput("请用 elementId 指定一张思维导图");
          const meta = { format: args.format, elementId: root.id };
          if (args.format === "xmind") {
            const [{ toXMind }, { zipSync }] = await Promise.all([
              import("@t3tools/pac-mindmap/xmind-output"), import("fflate"),
            ]);
            const base64 = Buffer.from(toXMind(root, zipSync)).toString("base64");
            return writeResult(doc, { ...meta, base64, mimeType: "application/vnd.xmind.workbook" });
          }
          const encode = args.format === "mm" ? toFreeMind : args.format === "opml" ? toOPML : toMarkdown;
          const text = encode(root);
          if (Buffer.byteLength(text) > limits.file) badInput("导出文件超过 5 MB，请精简内容或改用 XMind");
          return writeResult(doc, { ...meta, text });
        }
        const format = args.format === "svg" ? "svg" : "png";
        // A native Plait viewer cannot render a note's pictures, annotations and task state.
        // Dedicated maps use the editor's SVG even if another tab has the whiteboard open.
        const notesOnly = maps.length > 0 && maps.length === children.length && maps.every((root) =>
          editableTopics(root) && (root.pacView || root.pacTheme || root.pacShape || hasNote(root)));
        const browserResult = selected || notesOnly ? null : await requestBrowserExport(doc.id, format);
        if (browserResult) {
          const { data, width, height } = browserResult;
          const out = {
            boardId: doc.id, title: doc.title, link: boardLink(doc.id), format, renderer: "browser", width, height,
          };
          if (format === "svg") {
            out.svg = data;
          } else {
            out.__pacMcpContent = [{ type: "image", data, mimeType: "image/png" }];
          }
          return out;
        }
        const { svg, width, height } = renderBoardSvg(selected ? [selected] : children, { title: doc.title });
        const meta = writeResult(doc, { format, renderer: "server", ...(selected && { elementId: selected.id }) });
        if (format === "svg") {
          return { ...meta, width, height, svg };
        }
        const { Resvg } = await import("@resvg/resvg-js");
        const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(16e6 / (width * height)));
        const raster = new Resvg(svg, { fitTo: { mode: "zoom", value: scale }, font: { loadSystemFonts: true } }).render();
        const png = raster.asPng();
        return {
          ...meta, width: raster.width, height: raster.height,
          __pacMcpContent: [{ type: "image", data: Buffer.from(png).toString("base64"), mimeType: "image/png" }],
        };
      },
    },
  ],
});

// ------------------------------------------------------------------ http

const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml",
  ".png": "image/png", ".woff": "font/woff", ".woff2": "font/woff2",
  ".map": "application/json", ".ico": "image/x-icon",
};

async function serveStatic(req, res, pathname) {
  let file = join(DIST_DIR, pathname === "/" ? "index.html" : pathname);
  if (!file.startsWith(DIST_DIR)) return sendJson(res, 404, { error: "not_found" });
  let st = await stat(file).catch(() => null);
  if (!st?.isFile()) {
    file = join(DIST_DIR, "index.html");
    st = await stat(file).catch(() => null);
  }
  if (!st) return sendJson(res, 503, { error: "ui_not_built", message: "先跑 npm run build" });
  // Only a fingerprinted Vite bundle is public. A missing asset may have fallen
  // back to index.html, which must never get the requested bundle's lifetime.
  const bundle = /^\/assets\/[\w.-]+-[\w-]{8,16}\.(js|css)$/.test(pathname)
    && file === join(DIST_DIR, pathname);
  res.writeHead(200, {
    "content-type": MIME[extname(file)] ?? "application/octet-stream",
    "cache-control": bundle ? "public, max-age=31536000, immutable" : "no-store",
  });
  res.end(await readFile(file));
}

async function handleApi(req, res, pathname, query) {
  const visitor = readVisitor(req);
  if (pathname === "api/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store", connection: "keep-alive", "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");
    const client = { res, boardId: query.get("board") || null };
    sseClients.add(client);
    const leave = presence.join(query.get("note"), query.get("root"), visitor, (event, data) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    });
    req.on("close", () => { sseClients.delete(client); leave?.(); });
    // Edits can land between the initial GET and subscription or while SSE
    // reconnects. Subscribe first, then let the viewer compare versions.
    const note = query.get("note");
    if (note) {
      const doc = await store.read(note).catch(() => null);
      if (doc && sseClients.has(client)) {
        res.write(`event: board-changed\ndata: ${JSON.stringify({ id: doc.id, version: doc.version })}\n\n`);
      }
    }
    return;
  }
  if (pathname === "api/boards" && req.method === "GET") {
    return sendJson(res, 200, { boards: await listBoards(query.get("q")) });
  }
  if (pathname === "api/boards" && req.method === "POST") {
    const body = (await readJsonBody(req)) ?? {};
    const children = body.markdown ? boardFromMarkdown(body.title, body.markdown, body) : (body.children ?? []);
    const doc = await createBoard({ title: body.title, children, visitor });
    return sendJson(res, 201, doc);
  }
  const m = pathname.match(/^api\/boards\/([A-Za-z0-9._-]+)(\/[^/]+(?:\/[^/]+)?)?$/);
  if (m) {
    const [, id, sub] = m;
    if (!sub && req.method === "GET") return sendJson(res, 200, await getBoard(id));
    if (!sub && req.method === "PUT") {
      const body = (await readJsonBody(req)) ?? {};
      const doc = await commitBoard(id, body.expectedVersion, (b) => ({
        ...b,
        children: body.mindPatch !== undefined ? applyMindPatch(b.children, body.mindPatch) : body.children ?? b.children,
        ...(body.theme !== undefined ? { theme: body.theme } : {}),
      }), visitor);
      return sendJson(res, 200, doc);
    }
    if (sub === "/mind-presence" && req.method === "POST") {
      const accepted = presence.update(id, visitor, await readJsonBody(req, 1024) ?? {});
      return sendJson(res, 200, { accepted });
    }
    if (sub === "/mind-comments" && req.method === "GET") {
      return sendJson(res, 200, await comments.read(id));
    }
    if (sub === "/mind-comments" && req.method === "POST") {
      const result = await comments.update(id, await readJsonBody(req) ?? {}, visitor);
      ssePublish("mind-comments", { id, version: result.version });
      return sendJson(res, 200, result);
    }
    if (sub === "/thumb.svg" && req.method === "GET") {
      const doc = await getBoard(id);
      if (!doc) return sendJson(res, 404, { error: "not_found" });
      const { svg } = renderBoardSvg(doc.children ?? [], { title: doc.title });
      res.writeHead(200, {
        "content-type": "image/svg+xml; charset=utf-8",
        "cache-control": "no-cache",
        etag: `"v${doc.version}"`,
      });
      return res.end(svg);
    }
    if (sub === "/rename" && req.method === "POST") {
      const body = (await readJsonBody(req)) ?? {};
      const doc = await commitBoard(id, body.expectedVersion, (b) => ({ ...b, title: body.title ?? b.title }), visitor);
      return sendJson(res, 200, doc);
    }
    if (!sub && req.method === "DELETE") {
      const doc = await getBoard(id);
      await store.remove(id);
      library.invalidate();
      await comments.remove(id);
      ssePublish("board-deleted", { id });
      ssePublish("boards-changed", changedSummary(doc));
      return sendJson(res, 200, { deleted: true });
    }
    if (sub?.startsWith("/export/") && req.method === "POST") {
      const requestId = sub.slice("/export/".length);
      const pending = pendingExports.get(requestId);
      if (!pending || pending.boardId !== id) return sendJson(res, 404, { error: "no_such_request" });
      const body = (await readJsonBody(req)) ?? {};
      clearTimeout(pending.timer);
      pendingExports.delete(requestId);
      pending.resolve({ data: body.data, width: body.width, height: body.height });
      return sendJson(res, 200, { ok: true });
    }
  }
  sendJson(res, 404, { error: "not_found" });
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    const pathname = decodeURIComponent(url.pathname).replace(/^\/+|\/+$/g, "");
    if (url.pathname === "/healthz" || pathname === "healthz") {
      return sendJson(res, 200, { ok: true, version: VERSION });
    }
    if (url.pathname === "/mcp" || pathname === "mcp") {
      return await mcp.handle(req, res);
    }
    if (pathname.startsWith("api/")) return await handleApi(req, res, pathname, url.searchParams);
    if (req.method !== "GET") return sendJson(res, 405, { error: "method_not_allowed" });
    return await serveStatic(req, res, url.pathname);
  } catch (error) {
    if (error?.code === "version_conflict") {
      return sendJson(res, 409, error.toJSON ? error.toJSON() : { error: "version_conflict", message: error.message });
    }
    const status = error?.status && Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error(error);
    return sendJson(res, status, { error: error?.code ?? "error", message: error?.message ?? "internal error" });
  }
});

server.listen(PORT, process.env.PAC_LISTEN_HOST ?? "127.0.0.1", () => {
  console.log(`pac.board ${VERSION} listening on :${server.address().port}, data at ${DATA_DIR}`);
});
