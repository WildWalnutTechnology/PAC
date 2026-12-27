// oxlint-disable effecttsgo/extends-native-error -- Talks to app MCP endpoints with fetch, outside Effect.
import { BUSINESS_CENTRAL_MCP_URL } from "@t3tools/pac-contracts";

/**
 * Minimal MCP Streamable HTTP client for app endpoints: initialize, then one
 * request (tools/list or tools/call). Accepts JSON or SSE replies.
 */
export const MCP_CLIENT_PROTOCOL = "2025-06-18";

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; [key: string]: unknown };
}

export interface McpCallResult {
  content?: { type: string; text?: string; [key: string]: unknown }[];
  structuredContent?: unknown;
  isError?: boolean;
}

export class McpClientError extends Error {
  readonly code: number | undefined;
  constructor(message: string, code?: number) {
    super(message);
    this.code = code;
  }
}

type FetchLike = typeof fetch;

interface JsonRpcReply {
  jsonrpc: "2.0";
  id?: number | string | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function parseReply(data: string, id: number): JsonRpcReply | undefined {
  const payload: unknown = JSON.parse(data);
  const replies: unknown[] = Array.isArray(payload) ? payload : [payload];
  return replies.find((value): value is JsonRpcReply => {
    const reply = value as JsonRpcReply | null;
    return (
      reply?.jsonrpc === "2.0" &&
      (reply.id === id || reply.id === String(id)) &&
      ("result" in reply || "error" in reply)
    );
  });
}

function eventReply(block: string, id: number) {
  const data = block
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  if (!data) return;
  try {
    return parseReply(data, id);
  } catch {
    return; // Ignore keepalives and non-RPC events.
  }
}

/** Streaming servers can keep the connection open after the matching reply. */
async function readReply(response: Response, id: number): Promise<JsonRpcReply | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const mediaType = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  let events = mediaType === "text/event-stream";
  const decoder = new TextDecoder();
  let pending = "";
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 16 * 1024 * 1024) throw new McpClientError("MCP reply exceeds 16 MiB.");
      const chunk = decoder.decode(value, { stream: true });
      pending += chunk;
      // Some gateways lose the SSE media type on a second request. Only
      // recognize a stream at its first field, never in a JSON or HTML body.
      if (!events && (!mediaType || mediaType === "text/plain")) {
        events = /^(?:event|data|id|retry)?:/u.test(pending);
      }
      if (!events || !chunk.includes("\n")) continue;
      const frames = pending.split(/\r?\n\r?\n/u);
      pending = frames.pop() ?? "";
      for (const frame of frames) {
        const reply = eventReply(frame, id);
        if (reply) return reply;
      }
    }
    pending += decoder.decode();
    if (events) return eventReply(pending, id);
    if (!pending.trim()) return;
    try {
      return parseReply(pending, id);
    } catch {
      throw new McpClientError("MCP endpoint answered with invalid JSON.");
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export class McpHttpClient {
  private nextId = 1;
  private sessionId: string | undefined;
  private initialized = false;
  private initializing: Promise<void> | undefined;
  /** From the server's initialize reply. */
  serverInfo: { name?: string; version?: string } | undefined;
  protocolVersion: string | undefined;

  readonly endpoint: string;
  readonly headers: Record<string, string>;
  readonly fetchImpl: FetchLike;
  readonly timeoutMs: number;

  constructor(
    endpoint: string,
    headers: Record<string, string> = {},
    fetchImpl: FetchLike = fetch,
    timeoutMs = 30_000,
  ) {
    this.endpoint = endpoint;
    this.headers = headers;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  private async post(body: unknown, expectReply: boolean): Promise<JsonRpcReply | undefined> {
    const id = (body as { id?: number }).id ?? -1;
    const response = await this.fetchImpl(this.endpoint, {
      method: "POST",
      redirect: "error",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": this.protocolVersion ?? MCP_CLIENT_PROTOCOL,
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
        ...this.headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!response.ok) {
      // An upstream error page can echo a bearer token or other credentials.
      await response.body?.cancel().catch(() => undefined);
      throw new McpClientError(`MCP endpoint answered ${response.status}.`);
    }
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (!expectReply || response.status === 202 || response.status === 204) {
      await response.body?.cancel().catch(() => undefined);
      return undefined;
    }
    return readReply(response, id);
  }

  async request(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.initialized && method !== "initialize") await this.initialize();
    const id = this.nextId++;
    const reply = await this.post({ jsonrpc: "2.0", id, method, params }, true);
    if (!reply) throw new McpClientError(`No reply to ${method}.`);
    if (reply.error) throw new McpClientError(reply.error.message, reply.error.code);
    return reply.result;
  }

  /**
   * One handshake per client: concurrent callers wait for the same one, so no request leaves
   * before the session id arrived. A failed handshake is retried by the next caller.
   */
  async initialize(): Promise<void> {
    if (this.initialized) return;
    if (!this.initializing) {
      const task = this.performInitialize().then(() => {
        this.initialized = true;
      });
      this.initializing = task;
      task.catch(() => {
        if (this.initializing === task) this.initializing = undefined;
      });
    }
    return this.initializing;
  }

  private async performInitialize(): Promise<void> {
    // Business Central can include the environment and company in tool
    // schemas instead of requiring a single pinned tenant in HTTP headers.
    const headerless =
      this.endpoint === BUSINESS_CENTRAL_MCP_URL ||
      this.endpoint === BUSINESS_CENTRAL_MCP_URL + "/";
    const result = (await this.request("initialize", {
      protocolVersion: MCP_CLIENT_PROTOCOL,
      capabilities: headerless ? { experimental: { "x-ms-headerless": {} } } : {},
      clientInfo: { name: "pac-runtime", version: "1" },
    })) as { protocolVersion?: unknown; serverInfo?: unknown } | undefined;
    if (
      typeof result?.protocolVersion === "string" &&
      /^\d{4}-\d\d-\d\d$/u.test(result.protocolVersion)
    ) {
      this.protocolVersion = result.protocolVersion;
    }
    if (result?.serverInfo && typeof result.serverInfo === "object")
      this.serverInfo = result.serverInfo as { name?: string; version?: string };
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, false);
  }

  async listTools(): Promise<McpTool[]> {
    const tools: McpTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 20; page++) {
      const result = (await this.request("tools/list", cursor ? { cursor } : {})) as {
        tools?: McpTool[];
        nextCursor?: string;
      };
      tools.push(...(result?.tools ?? []));
      cursor = result?.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
    return (await this.request("tools/call", { name, arguments: args })) as McpCallResult;
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    await this.fetchImpl(this.endpoint, {
      method: "DELETE",
      redirect: "error",
      headers: {
        "mcp-session-id": this.sessionId,
        "mcp-protocol-version": this.protocolVersion ?? MCP_CLIENT_PROTOCOL,
        ...this.headers,
      },
      signal: AbortSignal.timeout(5_000),
    })
      .then((response) => response.body?.cancel())
      .catch(() => undefined);
  }
}

/** Header-safe JSON: non-ASCII escaped as \uXXXX so labels like "你" survive HTTP headers. */
export const asciiJson = (value: unknown): string =>
  JSON.stringify(value).replace(
    /[\u007f-￿]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
