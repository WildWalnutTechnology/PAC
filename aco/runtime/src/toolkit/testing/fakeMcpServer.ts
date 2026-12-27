// oxlint-disable effecttsgo/global-timers -- fake MCP server deliberately uses real response delays.
type Json = Record<string, unknown>;

/** Per-tool behavior of the fake upstream: wait before answering, or answer with a JSON-RPC error. */
export interface FakeToolBehavior {
  delayMs?: number;
  errorMessage?: string;
}

/** A tiny Streamable HTTP MCP server (JSON replies) as a fetch handler, with a switchable tool set. */
export class FakeMcpServer {
  tools: { name: string; description?: string; inputSchema?: Json; annotations?: Json }[];
  readonly calls: { name: string; args: Json; authorization: string | null }[] = [];
  readonly methods: string[] = [];
  requiredAuthorization: string | undefined;
  /** When on, initialize replies carry a session id and later requests must send it back. */
  requireSession = false;
  /** Per-tool delays and JSON-RPC error replies, looked up when a tools/call arrives. */
  behavior: ((name: string) => FakeToolBehavior | undefined) | undefined;

  constructor(tools: FakeMcpServer["tools"], requiredAuthorization?: string) {
    this.tools = tools;
    this.requiredAuthorization = requiredAuthorization;
  }

  async handle(request: Request): Promise<Response> {
    if (request.method === "DELETE") return new Response(null, { status: 200 });
    if (
      this.requiredAuthorization &&
      request.headers.get("authorization") !== this.requiredAuthorization
    )
      return new Response(null, { status: 401 });
    const message = JSON.parse(await request.text()) as {
      id?: number;
      method: string;
      params?: Json;
    };
    if (message.method) this.methods.push(message.method);
    if (
      this.requireSession &&
      message.method !== "initialize" &&
      !request.headers.get("mcp-session-id")
    )
      return new Response("missing mcp-session-id", { status: 400 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    let result: unknown;
    let error: { code: number; message: string } | undefined;
    if (message.method === "initialize")
      result = {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake", version: "1" },
      };
    else if (message.method === "tools/list") result = { tools: this.tools };
    else if (message.method === "tools/call") {
      const name = String(message.params?.name);
      this.calls.push({
        name,
        args: (message.params?.arguments as Json) ?? {},
        authorization: request.headers.get("authorization"),
      });
      const behavior = this.behavior?.(name);
      if (behavior?.delayMs) await new Promise((resolve) => setTimeout(resolve, behavior.delayMs));
      if (behavior?.errorMessage) error = { code: -32000, message: behavior.errorMessage };
      else
        result = {
          content: [{ type: "text", text: `${name} done` }],
          structuredContent: { ok: true, tool: name },
          isError: false,
        };
    } else result = {};
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result, error }), {
      headers: {
        "content-type": "application/json",
        ...(this.requireSession ? { "mcp-session-id": "fake-session-1" } : {}),
      },
    });
  }
}
