// @t3tools/pac-app-sdk: helpers for PAC desktop apps (06 桌面与应用).
// Zero runtime dependencies; Node >= 20; plain ESM so it can be copied into an
// app image without a build step. Types live in ./index.d.ts.

import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";

/** Header the PAC app gateway sets on every request it forwards to an app. */
export const VISITOR_HEADER = "x-pac-visitor";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

const VISITOR_KINDS = new Set(["user", "thread", "bot"]);

/**
 * Reads the visitor the gateway attached: `{ kind: "user"|"thread"|"bot", id, label }`.
 * Accepts an IncomingMessage, a headers object, or the raw header value.
 * Returns null when the header is missing or malformed (e.g. direct access in dev).
 */
export function readVisitor(source) {
  let raw = source;
  if (source && typeof source === "object") {
    const headers = "headers" in source && source.headers ? source.headers : source;
    raw = typeof headers.get === "function" ? headers.get(VISITOR_HEADER) : headers[VISITOR_HEADER];
  }
  if (Array.isArray(raw)) raw = raw[0];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let value;
  try {
    value = JSON.parse(raw);
  } catch {
    try {
      // Tolerate a base64-encoded JSON value (non-ASCII labels in headers).
      value = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  if (!VISITOR_KINDS.has(value.kind) || typeof value.id !== "string" || !value.id.trim())
    return null;
  // Only a human gateway identity may opt into legacy, unversioned editor writes.
  if (
    value.kind === "user" &&
    (value.botId != null || value.threadId != null || value.agent != null)
  )
    return null;
  return {
    kind: value.kind,
    id: value.id,
    label: typeof value.label === "string" && value.label !== "" ? value.label : value.id,
    ...(typeof value.threadId === "string" ? { threadId: value.threadId } : {}),
    ...(typeof value.botId === "string" ? { botId: value.botId } : {}),
  };
}

/** Short human label for "who changed this", e.g. "你" for the user. */
export function visitorLabel(visitor) {
  if (!visitor) return "本机";
  if (visitor.kind === "user") return visitor.label || "你";
  return visitor.label;
}

export class VersionConflictError extends Error {
  constructor(expectedVersion, latestVersion, latest) {
    super(`version conflict: expected ${expectedVersion}, latest is ${latestVersion}`);
    this.name = "VersionConflictError";
    this.code = "version_conflict";
    this.expectedVersion = expectedVersion;
    this.latestVersion = latestVersion;
    this.latest = latest;
    /** Optional: the part of the object the rejected write touched, as it is now (e.g. a range). */
    this.conflict = undefined;
  }
  toJSON() {
    return {
      error: this.code,
      message: this.message,
      expectedVersion: this.expectedVersion,
      latestVersion: this.latestVersion,
      latest: this.latest,
      ...(this.conflict === undefined ? {} : { conflict: this.conflict }),
    };
  }
}

/**
 * Pure check used by every versioned write. `expectedVersion` undefined/null
 * means "no precondition" (last writer wins); otherwise it must equal the
 * current version or a VersionConflictError carrying the latest value is thrown.
 */
export function checkVersion(current, expectedVersion) {
  if (expectedVersion === undefined || expectedVersion === null) return;
  if (current.version !== expectedVersion) {
    throw new VersionConflictError(expectedVersion, current.version, current);
  }
}

const SAFE_KEY = /^[A-Za-z0-9._-]{1,128}$/;
const EDIT_ID = /^[A-Za-z0-9_-]{32}$/;

/** Only the gateway may attach this receipt to a save in the owner's UI. */
export function readEditRequest(req) {
  const visitor = readVisitor(req);
  const id = req.headers["x-pac-edit-id"];
  const resource = req.headers["x-pac-edit-resource"];
  if (
    visitor?.kind !== "user" ||
    visitor.id !== "owner" ||
    visitor.botId ||
    visitor.threadId ||
    typeof id !== "string" ||
    !EDIT_ID.test(id) ||
    typeof resource !== "string" ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(resource)
  )
    return undefined;
  return { id, resource };
}

/**
 * JSON documents on disk, one file per key, each with an integer `version`.
 * Writes are atomic (tmp + rename) and serialized per key inside the process.
 */
export class VersionedStore {
  constructor(dir) {
    this.dir = dir;
    this.queues = new Map();
  }

  async init() {
    await NodeFSP.mkdir(this.dir, { recursive: true });
    return this;
  }

  pathFor(key) {
    if (!SAFE_KEY.test(key))
      throw Object.assign(new Error(`invalid key: ${key}`), { code: "invalid_key" });
    return NodePath.join(this.dir, `${key}.json`);
  }

  async list() {
    const names = await NodeFSP.readdir(this.dir).catch(() => []);
    const out = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      const doc = await this.read(name.slice(0, -5));
      if (doc) out.push(doc);
    }
    return out;
  }

  async #record(key) {
    try {
      return JSON.parse(await NodeFSP.readFile(this.pathFor(key), "utf8"));
    } catch (error) {
      if (error && error.code === "ENOENT") return null;
      throw error;
    }
  }

  async read(key) {
    const doc = await this.#record(key);
    if (doc) delete doc._pacEdit;
    return doc;
  }

  /** A receipt is private to the gateway. Never return document contents, including in conflicts. */
  async probeEdit(req, res, key) {
    const id = req.headers["x-pac-edit-probe"];
    if (req.method !== "HEAD" || typeof id !== "string" || !EDIT_ID.test(id) || readVisitor(req)) {
      res.writeHead(404).end();
      return;
    }
    const doc = await this.serialize(key, () => this.#record(key));
    const receipt = doc?._pacEdit;
    const matches =
      !doc?.deletedAt &&
      doc?.updatedBy?.kind === "user" &&
      doc.updatedBy.id === "owner" &&
      receipt?.id === id &&
      Number.isSafeInteger(receipt.version) &&
      receipt.version > 0 &&
      receipt.version <= doc.version;
    res
      .writeHead(204, {
        "cache-control": "no-store",
        "x-pac-edit-status": matches ? "committed" : "absent",
        ...(matches ? { "x-pac-revision": String(receipt.version) } : {}),
      })
      .end();
  }

  /**
   * Applies `update(current|null) => nextData` under the version check.
   * Returns the stored document `{ ...nextData, version, updatedAt, updatedBy? }`.
   */
  async write(key, expectedVersion, update, meta = {}) {
    return this.serialize(key, async () => {
      const current = await this.#record(key);
      const previousEdit = current?._pacEdit;
      if (current) delete current._pacEdit;
      if (current) checkVersion(current, expectedVersion);
      else if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion !== 0) {
        throw new VersionConflictError(expectedVersion, 0, null);
      }
      const next = await update(current);
      const doc = {
        ...next,
        version: (current?.version ?? 0) + 1,
        updatedAt: new Date().toISOString(),
        ...(meta.updatedBy ? { updatedBy: meta.updatedBy } : {}),
      };
      delete doc._pacEdit;
      const receipt =
        meta.edit?.resource === key &&
        meta.updatedBy?.kind === "user" &&
        meta.updatedBy.id === "owner"
          ? { id: meta.edit.id, version: doc.version }
          : meta.keepEdit
            ? previousEdit
            : undefined;
      const file = this.pathFor(key);
      const tmp = `${file}.${NodeCrypto.randomUUID()}.tmp`;
      // The same rename commits the content and its proof, even if the HTTP reply is lost.
      await NodeFSP.writeFile(tmp, JSON.stringify(receipt ? { ...doc, _pacEdit: receipt } : doc));
      await NodeFSP.rename(tmp, file);
      return doc;
    });
  }

  async remove(key, expectedVersion) {
    return this.serialize(key, async () => {
      if (expectedVersion !== undefined) {
        const current = await this.read(key);
        if (!current) throw new VersionConflictError(expectedVersion, 0, null);
        checkVersion(current, expectedVersion);
      }
      await NodeFSP.unlink(this.pathFor(key)).catch((error) => {
        if (error.code !== "ENOENT" || expectedVersion !== undefined) throw error;
      });
    });
  }

  serialize(key, fn) {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const settled = run.catch(() => undefined);
    this.queues.set(key, settled);
    settled.then(() => {
      if (this.queues.get(key) === settled) this.queues.delete(key);
    });
    return run;
  }
}

/** A file changed this recently may change again without its timestamps or size moving. */
const SETTLED_MS = 2_000;
const STATS_AT_ONCE = 32;
/** Kept projections, in JSON characters. Files beyond it are read on every list. */
const PROJECTED_CHARS = 16 * 1024 * 1024;

function deepFreeze(value) {
  if (value && typeof value === "object") Object.values(value).forEach(deepFreeze);
  return Object.freeze(value);
}

/**
 * A VersionedStore whose `listProjected()` returns `project(doc)` for every document and
 * re-reads only the files that changed since the last call, by this process or any other.
 * Only the projections stay in memory. `project` must be pure and return plain data.
 */
export class ProjectedStore extends VersionedStore {
  #project;
  #kept = new Map(); // key -> { signature, value, chars }
  #chars = 0;

  constructor(dir, project) {
    super(dir);
    this.#project = project;
  }

  /**
   * Every list looks at each file, so an edit from outside shows in the next one. Missing and
   * unreadable files get no entry: read() decides what they mean. Callbacks cost half the CPU
   * of one promise per file, and with small files this is most of the work.
   */
  #stats(keys) {
    return new Promise((resolve) => {
      const found = new Map();
      let left = keys.length;
      const done = () => --left || resolve(found);
      for (const key of keys) {
        if (!SAFE_KEY.test(key)) {
          done();
          continue;
        }
        NodeFS.stat(this.pathFor(key), { bigint: true }, (error, file) => {
          if (!error)
            found.set(key, {
              signature: `${file.dev}/${file.ino}/${file.size}/${file.mtimeNs}/${file.ctimeNs}`,
              settled: Date.now() - Number(file.ctimeMs) > SETTLED_MS,
            });
          done();
        });
      }
    });
  }

  #forget(key) {
    this.#chars -= this.#kept.get(key)?.chars ?? 0;
    this.#kept.delete(key);
  }

  /** Same documents, order and errors as `list()`. The entries are frozen, the array is not. */
  async listProjected() {
    const names = await NodeFSP.readdir(this.dir).catch(() => []);
    const keys = names.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
    const present = new Set(keys);
    for (const key of this.#kept.keys()) if (!present.has(key)) this.#forget(key);
    const out = [];
    for (let at = 0; at < keys.length; at += STATS_AT_ONCE) {
      const batch = keys.slice(at, at + STATS_AT_ONCE);
      const stats = await this.#stats(batch);
      for (const key of batch) {
        const stat = stats.get(key);
        const kept = this.#kept.get(key);
        if (kept && kept.signature === stat?.signature) {
          out.push(kept.value);
          continue;
        }
        this.#forget(key);
        // Read after the stat: a change in between leaves an old signature, so it is read again.
        const doc = await this.read(key);
        if (!doc) continue;
        const value = deepFreeze(this.#project(doc));
        out.push(value);
        if (!stat?.settled) continue;
        const chars = JSON.stringify(value)?.length ?? 0;
        this.#forget(key); // Another list may have kept it during the read.
        if (this.#chars + chars > PROJECTED_CHARS) continue;
        this.#kept.set(key, { signature: stat.signature, value, chars });
        this.#chars += chars;
      }
    }
    return out;
  }
}

export async function readJsonBody(req, limitBytes = 5 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limitBytes) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400, code: "parse_error" });
  }
}

export function sendJson(res, status, body, headers = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(text);
}

/** Server-sent events fan-out. `hub.handle(req, res, topic?)`, `hub.publish(topic, event, data)`. */
export function createSseHub({ heartbeatMs = 25_000 } = {}) {
  const clients = new Set();
  const timer = setInterval(() => {
    for (const client of clients) client.res.write(": ping\n\n");
  }, heartbeatMs);
  timer.unref?.();
  return {
    handle(req, res, topic = "*") {
      res.writeHead(200, {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-store",
        connection: "keep-alive",
        "x-accel-buffering": "no",
      });
      res.write(": connected\n\n");
      const client = { res, topic };
      clients.add(client);
      req.on("close", () => clients.delete(client));
    },
    publish(topic, event, data) {
      const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
      for (const client of clients) {
        if (client.topic === "*" || client.topic === topic) client.res.write(frame);
      }
    },
    get size() {
      return clients.size;
    },
    close() {
      clearInterval(timer);
      for (const client of clients) client.res.end();
      clients.clear();
    },
  };
}

export class McpToolError extends Error {
  constructor(message, data) {
    super(message);
    this.name = "McpToolError";
    this.data = data;
  }
}

function rpcError(id, code, message, data) {
  return {
    jsonrpc: "2.0",
    id: id ?? null,
    error: { code, message, ...(data === undefined ? {} : { data }) },
  };
}

function toolResult(value) {
  const structured =
    value && typeof value === "object" && !Array.isArray(value) ? value : { result: value };
  return {
    content: [{ type: "text", text: JSON.stringify(value ?? null) }],
    structuredContent: structured,
  };
}

function toolErrorResult(error) {
  const payload =
    error instanceof VersionConflictError
      ? error.toJSON()
      : {
          error: error.code ?? "tool_error",
          message: error.message,
          ...(error.data ? { details: error.data } : {}),
        };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

/**
 * Builds a JSON-RPC dispatcher for the MCP methods an app needs:
 * initialize, ping, tools/list, tools/call (+ notifications, which get no reply).
 * `permissions`: optional pac-app.json permissions. Availability never implies authorization.
 */
export function createMcpServer({ name, version, tools, instructions, permissions, maxBodyBytes }) {
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const actions = new Map();
  for (const tool of tools) {
    const permission = permissions?.[tool.name];
    const action = permission?.action;
    if (!action) continue;
    const fields = action.versionFields ?? [];
    if (
      (action.version !== "none" && !fields.length) ||
      fields.some((field) => !Object.hasOwn(tool.inputSchema?.properties ?? {}, field)) ||
      (action.preview &&
        (!byName.has(action.preview) || permissions[action.preview]?.effect !== "read")) ||
      (action.undo && (!byName.has(action.undo) || permissions[action.undo]?.effect !== "write")) ||
      (tool.annotations?.readOnlyHint != null &&
        tool.annotations.readOnlyHint !== (permission.effect === "read"))
    ) {
      throw new Error(`Action declaration does not match MCP tool: ${tool.name}`);
    }
    actions.set(tool.name, { ...action, effect: permission.effect });
  }

  async function dispatch(message, ctx) {
    if (
      !message ||
      typeof message !== "object" ||
      message.jsonrpc !== "2.0" ||
      typeof message.method !== "string"
    ) {
      return rpcError(message?.id, -32600, "Invalid Request");
    }
    const isNotification = message.id === undefined || message.id === null;
    const { id, method } = message;
    const params = message.params ?? {};
    let response;
    switch (method) {
      case "initialize":
        response = {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion:
              typeof params.protocolVersion === "string"
                ? params.protocolVersion
                : MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name, version },
            ...(instructions ? { instructions } : {}),
          },
        };
        break;
      case "ping":
        response = { jsonrpc: "2.0", id, result: {} };
        break;
      case "tools/list":
        response = {
          jsonrpc: "2.0",
          id,
          result: {
            tools: tools.map((tool) => ({
              name: tool.name,
              description: tool.description,
              inputSchema: tool.inputSchema ?? { type: "object" },
              ...(tool.annotations ? { annotations: tool.annotations } : {}),
              ...(actions.has(tool.name)
                ? { _meta: { "pac/action": actions.get(tool.name) } }
                : {}),
            })),
          },
        };
        break;
      case "tools/call": {
        const tool = byName.get(params.name);
        if (!tool) {
          response = rpcError(id, -32602, `Unknown tool: ${params.name}`);
          break;
        }
        try {
          const args = params.arguments ?? {};
          const action = actions.get(tool.name);
          if (ctx?.visitor?.kind !== "user" && action?.userOnly) {
            throw Object.assign(new McpToolError("请在应用中人工完成此操作。"), {
              code: "user_required",
            });
          }
          if (
            action?.version === "required" ||
            (ctx?.visitor?.kind !== "user" && action?.version === "agent-required")
          ) {
            const missing = action.versionFields.filter(
              (field) => args[field] == null || args[field] === "",
            );
            if (missing.length) {
              throw Object.assign(
                new McpToolError(
                  `缺少已读版本 ${missing.join(", ")}。请重读后核对修改，无法核对时仅生成草稿。`,
                  {
                    missing,
                    next: "reread",
                    fallback: "draft",
                  },
                ),
                { code: "version_required" },
              );
            }
          }
          const value = await tool.handler(args, ctx);
          response = { jsonrpc: "2.0", id, result: toolResult(value) };
        } catch (error) {
          response = { jsonrpc: "2.0", id, result: toolErrorResult(error) };
        }
        break;
      }
      default:
        if (method.startsWith("notifications/")) return null;
        response = rpcError(id, -32601, `Method not found: ${method}`);
    }
    return isNotification ? null : response;
  }

  /** node:http handler for the MCP endpoint (POST only; GET streams are not offered). */
  async function handle(req, res) {
    if (req.method === "DELETE") {
      res.writeHead(204).end();
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(405, { allow: "POST" }).end();
      return;
    }
    let body;
    try {
      body = await readJsonBody(req, maxBodyBytes);
    } catch (error) {
      sendJson(res, error.status === 413 ? 413 : 400, rpcError(null, -32700, "Parse error"));
      return;
    }
    const ctx = { visitor: readVisitor(req), req };
    const sessionHeader = req.headers["mcp-session-id"];
    const headers = {};
    if (Array.isArray(body)) {
      const replies = (await Promise.all(body.map((m) => dispatch(m, ctx)))).filter(Boolean);
      if (replies.length === 0) res.writeHead(202).end();
      else sendJson(res, 200, replies, headers);
      return;
    }
    const reply = await dispatch(body, ctx);
    if (!reply) {
      res.writeHead(202).end();
      return;
    }
    if (body.method === "initialize" && !sessionHeader)
      headers["mcp-session-id"] = NodeCrypto.randomUUID();
    sendJson(res, 200, reply, headers);
  }

  return { dispatch, handle, tools };
}
