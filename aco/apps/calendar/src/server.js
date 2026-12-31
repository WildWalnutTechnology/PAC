// 日历 (pac.calendar): a PAC desktop app. One process serves the web UI, a JSON API for that
// UI, live updates over SSE, /healthz and the MCP endpoint. Each event is a JSON file under
// $PAC_DATA_DIR/events (a Docker volume) with its own version; every write names the version
// it read, so you and an agent editing the same event never overwrite each other (06 · 6.11).

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

import {
  createMcpServer,
  createSseHub,
  ProjectedStore,
  readEditRequest,
  readJsonBody,
  readVisitor,
  sendJson,
  VersionConflictError,
} from "@t3tools/pac-app-sdk";

import {
  InputError,
  eventsBetween,
  listRange,
  mergeEvent,
  normalizeEvent,
  publicEvent,
} from "./model.js";

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(here, "..", "public");
const PORT = Number(process.env.PORT ?? 8080);
const DATA_DIR = process.env.PAC_DATA_DIR ?? "/data";
const manifest = JSON.parse(await readFile(join(here, "..", "pac-app.json"), "utf8"));
const VERSION = manifest.version;

const store = await new ProjectedStore(join(DATA_DIR, "events"), publicEvent).init();
const events = createSseHub();

const who = (visitor) =>
  visitor ? { kind: visitor.kind, id: visitor.id, label: visitor.label } : undefined;

const notFound = (id) =>
  Object.assign(new Error(`没有这个日程：${id}`), { status: 404, code: "not_found" });

function requireVersion(value) {
  const version = typeof value === "string" && value !== "" ? Number(value) : value;
  if (!Number.isInteger(version) || version < 1) {
    throw new InputError("缺少 expectedVersion（上次读到的 version）");
  }
  return version;
}

function requireId(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(value)) {
    throw new InputError("缺少有效的日程 id");
  }
  return value;
}

async function listEvents(input) {
  const { from, to } = listRange(input);
  const all = await store.listProjected();
  const limit = Math.min(Math.max(Number(input?.limit) || 200, 1), 500);
  const visible = input?.calendar === "1" ? all.filter(item => !item.prUrl) : all;
  return eventsBetween(visible, from, to).slice(0, limit);
}

async function getEvent(id) {
  const doc = await store.read(requireId(id));
  if (!doc) throw notFound(id);
  return publicEvent(doc);
}

function changed(kind, event) {
  events.publish("*", kind, event);
}

function sendEdit(res, status, event, edit) {
  if (edit?.resource === event.id) res.setHeader("X-PAC-Edit-Id", edit.id);
  res.setHeader("X-PAC-Event-Id", event.id);
  res.setHeader("X-PAC-Revision", String(event.version));
  return sendJson(res, status, event);
}

async function createEvent(input, visitor, edit) {
  const fields = normalizeEvent(input ?? {});
  const id = edit ? requireId(edit.resource) : randomUUID().slice(0, 12);
  const doc = await store.write(id, 0, () => ({ id, ...fields }), { updatedBy: who(visitor), edit });
  const event = publicEvent(doc);
  changed("created", event);
  return event;
}

async function updateEvent(id, expectedVersion, patch, visitor, edit) {
  const key = requireId(id);
  const version = requireVersion(expectedVersion);
  if (!(await store.read(key))) throw notFound(key);
  const doc = await store.write(
    key,
    version,
    (current) => {
      if (!current) throw notFound(key);
      return { id: key, ...mergeEvent(current, patch ?? {}) };
    },
    { updatedBy: who(visitor), edit },
  );
  const event = publicEvent(doc);
  changed("updated", event);
  return event;
}

async function deleteEvent(id, expectedVersion) {
  const key = requireId(id);
  const version = requireVersion(expectedVersion);
  const current = await store.read(key);
  if (!current) throw notFound(key);
  await store.remove(key, version);
  changed("deleted", { id: key });
  return { deleted: key };
}

// ---------------------------------------------------------------- MCP tools

const fieldProps = {
  assignee: { type: ["string", "null"], enum: ["me", "agent", null], description: "待办负责人 me（用户）或 agent。普通日程省略。start 是到期时间。" },
  completedAt: { type: ["string", "null"], description: "待办实际完成的 ISO 时间，null 重新打开" },
  prUrl: { type: ["string", "null"], description: "用户提交的 GitHub PR 链接，start 为创建时间。与待办互斥。" },
  title: { type: "string", description: "标题" },
  start: {
    type: "string",
    description: "开始：ISO 时间（2026-11-16T15:00:00+08:00）；全天日程写日期 2026-11-16",
  },
  end: { type: "string", description: "结束，格式同 start。可省略" },
  allDay: { type: "boolean", description: "全天日程" },
  location: { type: "string" },
  notes: { type: "string" },
};

const mcp = createMcpServer({
  name: "pac.calendar",
  version: VERSION,
  permissions: manifest.permissions,
  instructions:
    '日历应用。修改和删除都要带 expectedVersion（来自 events.list 返回的 version）；版本不一致时返回 version_conflict 和这条日程的最新内容，请重读后再提交。创建或更新日程后，调用 pac_desktop_open(appId="pac.calendar") 在右侧栏向用户展示最新日程。',
  tools: [
    {
      name: "events.list",
      description: "按 id 精确读取日程，或列出一段时间里的日程（默认今天起 30 天）。带每条的 version。",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "日程 id，指定时忽略日期和条数" },
          from: { type: "string", description: "起点，ISO 时间或日期" },
          to: { type: "string", description: "终点，ISO 时间或日期" },
          limit: { type: "integer", description: "最多返回几条，默认 200" },
        },
      },
      annotations: { readOnlyHint: true },
      handler: async (args) => ({ events: args?.id === undefined ? await listEvents(args) : [await getEvent(args.id)] }),
    },
    {
      name: "events.create",
      description: "新建一条日程，返回它和它的 version。",
      inputSchema: { type: "object", properties: fieldProps, required: ["title", "start"] },
      handler: async (args, { visitor }) => createEvent(args, visitor),
    },
    {
      name: "events.update",
      description:
        "修改一条日程：只改给出的字段，传 null 清空 end、location 或 notes。必须带 expectedVersion。",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string" },
          expectedVersion: { type: "integer", description: "上次读到的 version" },
          ...fieldProps,
        },
        required: ["id", "expectedVersion"],
      },
      handler: async (args, { visitor }) => {
        const { id, expectedVersion, ...patch } = args;
        return updateEvent(id, expectedVersion, patch, visitor);
      },
    },
    {
      name: "events.delete",
      description: "删除一条日程。必须带 expectedVersion。",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" }, expectedVersion: { type: "integer" } },
        required: ["id", "expectedVersion"],
      },
      annotations: { destructiveHint: true },
      handler: async (args) => deleteEvent(args.id, args.expectedVersion),
    },
  ],
});

// ---------------------------------------------------------------- http

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
};

async function serveStatic(res, name) {
  const safe = name.replace(/^\/+/, "") || "index.html";
  if (!/^[A-Za-z0-9._-]+$/.test(safe)) return false;
  try {
    const body = await readFile(safe === "pac-locale.js"
      ? new URL(import.meta.resolve("@t3tools/pac-app-sdk/locale"))
      : safe === "pac-bridge.js"
      ? new URL(import.meta.resolve("@t3tools/pac-app-sdk/browser"))
      : join(PUBLIC_DIR, safe));
    res.writeHead(200, {
      "content-type": MIME[extname(safe)] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(body);
    return true;
  } catch {
    return false;
  }
}

function sendError(res, error) {
  if (error instanceof VersionConflictError) {
    sendJson(res, 409, {
      ...error.toJSON(),
      message: "这条日程刚被改过。已拿到最新内容，请重新提交。",
    });
    return;
  }
  const status = error.status ?? 500;
  sendJson(res, status, {
    error: error.code ?? (status === 500 ? "internal" : "bad_request"),
    message: error.message,
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://app");
  const path = url.pathname;
  try {
    if (path === "/healthz")
      return sendJson(res, 200, { ok: true, app: "pac.calendar", version: VERSION });
    const probe = /^\/_pac\/edit\/([A-Za-z0-9_-]{1,64})$/.exec(path);
    if (probe) return await store.probeEdit(req, res, probe[1]);
    if (path === "/mcp") return await mcp.handle(req, res);
    if (path === "/api/work" && req.method === "GET") {
      const items = (await store.listProjected()).filter(item => item.assignee || item.prUrl);
      return sendJson(res, 200, { items });
    }
    if (path === "/api/stream") return events.handle(req, res, "*");
    if (path === "/api/events" && req.method === "GET") {
      const query = Object.fromEntries(url.searchParams);
      return sendJson(res, 200, { events: await listEvents(query) });
    }
    if (path === "/api/events" && req.method === "POST") {
      const edit = readEditRequest(req);
      return sendEdit(res, 201, await createEvent(await readJsonBody(req), readVisitor(req), edit), edit);
    }
    const match = /^\/api\/events\/([A-Za-z0-9._-]+)$/.exec(path);
    if (match && req.method === "GET") return sendJson(res, 200, await getEvent(match[1]));
    if (match && req.method === "PATCH") {
      const body = (await readJsonBody(req)) ?? {};
      const { expectedVersion, ...patch } = body;
      const edit = readEditRequest(req);
      return sendEdit(res, 200, await updateEvent(match[1], expectedVersion, patch, readVisitor(req), edit), edit);
    }
    if (match && req.method === "DELETE") {
      return sendJson(
        res,
        200,
        await deleteEvent(match[1], url.searchParams.get("expectedVersion")),
      );
    }
    if (req.method === "GET" && (await serveStatic(res, path === "/" ? "index.html" : path)))
      return;
    sendJson(res, 404, { error: "not_found", message: "没有这个地址" });
  } catch (error) {
    sendError(res, error);
  }
});

server.listen(PORT, process.env.PAC_LISTEN_HOST, () => console.log(`pac.calendar listening on :${server.address().port}, data in ${DATA_DIR}`));

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    events.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
