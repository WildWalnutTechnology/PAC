// oxlint-disable effecttsgo/extends-native-error -- The app MCP client reports JSON-RPC failures outside Effect.
/**
 * Minimal MCP Streamable HTTP client for app endpoints: initialize, then one
 * request (tools/list or tools/call). Accepts JSON or SSE replies.
 */
export const MCP_CLIENT_PROTOCOL = "2025-06-18";

export interface McpTool {
  name: string;
  _meta?: Record<string, unknown>;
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

async function readReply(response: Response, id: number): Promise<JsonRpcReply | undefined> {
  if (response.status === 202 || response.status === 204) return undefined;
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  if (!response.ok)
    throw new McpClientError(`MCP endpoint answered ${response.status}: ${text.slice(0, 300)}`);
  const candidates: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const block of text.split(/\r?\n\r?\n/)) {
      const data = block
        .split(/\r?\n/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n");
      if (data) {
        try {
          candidates.push(JSON.parse(data));
        } catch {
          // keep looking
        }
      }
    }
  } else if (text.trim()) {
    try {
      candidates.push(JSON.parse(text));
    } catch {
      throw new McpClientError("MCP endpoint answered with invalid JSON.");
    }
  }
  for (const candidate of candidates.flatMap((value) => (Array.isArray(value) ? value : [value]))) {
    const reply = candidate as JsonRpcReply;
    if (reply && reply.jsonrpc === "2.0" && reply.id === id) return reply;
  }
  return undefined;
}

export class McpHttpClient {
  private nextId = 1;
  private sessionId: string | undefined;
  private initialized = false;
  /** Server-provided usage instructions from the MCP `initialize` reply, if any. */
  serverInstructions: string | undefined;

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
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": MCP_CLIENT_PROTOCOL,
        ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
        ...this.headers,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const session = response.headers.get("mcp-session-id");
    if (session) this.sessionId = session;
    if (!expectReply) {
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

  async initialize(): Promise<void> {
    this.initialized = true;
    const result = (await this.request("initialize", {
      protocolVersion: MCP_CLIENT_PROTOCOL,
      capabilities: {},
      clientInfo: { name: "pac-runtime", version: "1" },
    })) as { instructions?: unknown } | undefined;
    if (typeof result?.instructions === "string" && result.instructions.trim().length > 0) {
      this.serverInstructions = result.instructions.trim();
    }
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
      headers: { "mcp-session-id": this.sessionId, ...this.headers },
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
