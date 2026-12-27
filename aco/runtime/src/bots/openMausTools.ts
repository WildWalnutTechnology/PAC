// oxlint-disable effecttsgo/node-builtin-import -- answers MCP requests on the home instance's local listener.
import type * as NodeHttp from "node:http";
import { PAC_MCP_CONTENT, pacMcpText, type PacTool } from "../module.ts";
import { object } from "./openMausHost.ts";

export interface MausTools {
  list(): Promise<Pick<PacTool, "name" | "description" | "inputSchema">[]>;
  call(name: string, args: Record<string, unknown>): Promise<unknown>;
}

/** One stateless Streamable HTTP exchange. The caller has already authenticated the request. */
export function answerMausTools(
  req: NodeHttp.IncomingMessage,
  res: NodeHttp.ServerResponse,
  tools: MausTools,
) {
  const send = (status: number, value?: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(value));
  };
  if (req.method !== "POST") {
    send(405);
    return;
  }
  const handle = async () => {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 1_000_000) {
        send(413);
        return;
      }
    }
    const msg = object(JSON.parse(body));
    if (msg.id === undefined) {
      send(202);
      return;
    }
    const base = { jsonrpc: "2.0", id: msg.id };
    const result = (value: unknown) => send(200, { ...base, result: value });
    const params = object(msg.params);
    if (msg.method === "initialize")
      return result({
        protocolVersion: params.protocolVersion ?? "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "pac", version: "1.0.0" },
      });
    if (msg.method === "ping") return result({});
    if (msg.method === "tools/list") return result({ tools: await tools.list() });
    if (msg.method !== "tools/call" || typeof params.name !== "string")
      return send(200, { ...base, error: { code: -32601, message: "Method not found" } });
    try {
      const value = await tools.call(params.name, object(params.arguments));
      // The HTTP MCP client needs screenshots as image blocks, not base64 inside a JSON string.
      const extra = object(value)[PAC_MCP_CONTENT];
      let data = value;
      if (Array.isArray(extra)) {
        const { [PAC_MCP_CONTENT]: _content, ...metadata } = object(value);
        data = metadata;
      }
      const text =
        pacMcpText(value) ?? (typeof data === "string" ? data : JSON.stringify(data ?? null));
      result({ content: [{ type: "text", text }, ...(Array.isArray(extra) ? extra : [])] });
    } catch (error) {
      result({
        isError: true,
        content: [
          { type: "text", text: error instanceof Error ? error.message : "PAC 工具执行失败" },
        ],
      });
    }
  };
  void handle().catch(() => {
    if (!res.headersSent) send(400);
  });
}
