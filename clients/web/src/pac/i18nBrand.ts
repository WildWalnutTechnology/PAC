/**
 * The PAC product shows no T3 branding (decided to keep upstream merges cheap: the upstream text
 * stays, the PAC output layer rewrites it). Translation catalogs pass through here as they load:
 * "T3 Code", and "T3" naming this App or its server ("T3 会话", "T3 服务器"), read "Pac".
 * "T3 Connect" and "T3 Chat" are other T3 products and keep their names.
 */
import { resolveT3McpToolDefinition } from "@t3tools/shared/t3McpToolPresentation";
import { isPacProduct } from "./product";

export { isPacProduct };

const APP_NAME = /T3[ -]Code|T3(?![ -](?:Connect|Chat))(?!\w|\.\w)/g;

export function pacBrandText(text: string): string {
  return text.replace(APP_NAME, "Pac");
}

/** Hard-coded copy outside the catalogs (labels, error messages): rebranded in the PAC product only. */
export function pacBrand(text: string): string {
  return isPacProduct() ? pacBrandText(text) : text;
}

/** The T3 MCP server (`t3-code`) shows as "PAC Tool" in tool activity, e.g. "已使用 PAC Tool 集成". */
const T3_TOOL_SOURCE_NAME = /^(?:t3[-_ ]?code(?:[-_]direct)?|editor_t3_?code_[0-9a-f]{8})$/i;
const T3_TOOL_SOURCE_KEY = /^mcp:(?:t3[-_ ]?code(?:[-_]direct)?|editor_t3_?code_[0-9a-f]{8})$/i;

export function pacBrandToolSource<T extends { readonly key: string; readonly name: string }>(
  source: T,
): T {
  if (T3_TOOL_SOURCE_KEY.test(source.key) || T3_TOOL_SOURCE_NAME.test(source.name)) {
    return { ...source, name: "PAC Tool" };
  }
  return { ...source, name: pacBrandText(source.name) };
}

const ANTIGRAVITY_RUN_PREFIX = /^Run(?:ning)?\s+/i;
const TRAILING_COMPLETE = /\s+(?:complete|completed)\s*$/i;
const T3_MCP_SERVER_TOKEN = "(?:t3[-_ ]?code(?:[-_]direct)?|editor_t3_?code_[0-9a-f]{8})";
const T3_MCP_PREFIX_EXACT = new RegExp(
  `^(?:mcp__(?:${T3_MCP_SERVER_TOKEN})__|mcp[-_](?:${T3_MCP_SERVER_TOKEN})[-_]|(?:${T3_MCP_SERVER_TOKEN})(?:__|::|[.:/]|\\s*·\\s*))(?<tool>.+)$`,
  "i",
);
const T3_MCP_OPENCODE_PREFIX = /^t3-code-(?<rest>.+)$/i;
const T3_MCP_SUFFIX_EXACT =
  /^(?<tool>[A-Za-z0-9][A-Za-z0-9_.-]*?)(?:\s*\(t3[-_ ]?code\s+MCP\s+Server\)(?::.*)?$|[-_.]t3[-_ ]?code$)/i;
const T3_MCP_EMBEDDED_PREFIX = new RegExp(
  `\\b(?:mcp__(?:${T3_MCP_SERVER_TOKEN})__|mcp[-_](?:${T3_MCP_SERVER_TOKEN})[-_]|(?:${T3_MCP_SERVER_TOKEN})(?:__|::|[.:/]))(?=[A-Za-z0-9])`,
  "gi",
);
const T3_MCP_SERVER_PAREN = /\(t3[-_ ]?code\s+MCP\s+Server\)/gi;

function parseT3CodeMcpToolLabel(
  raw: string,
): { readonly tool: string; readonly isPrompt: boolean } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const isPrompt = trimmed.endsWith("?");
  const withoutPrompt = isPrompt ? trimmed.slice(0, -1).trim() : trimmed;
  const withoutComplete = withoutPrompt.replace(TRAILING_COMPLETE, "").trim();
  const body = withoutComplete.replace(ANTIGRAVITY_RUN_PREFIX, "").trim();

  const exact = T3_MCP_PREFIX_EXACT.exec(body) ?? T3_MCP_SUFFIX_EXACT.exec(body);
  const exactTool = exact?.groups?.tool?.trim();
  if (exactTool) {
    return { tool: exactTool, isPrompt };
  }

  const opencode = T3_MCP_OPENCODE_PREFIX.exec(body);
  const rest = opencode?.groups?.rest?.trim();
  if (rest) {
    // OpenCode thread-scoped names look like `t3-code-thread_1_pac_call`.
    const pacIndex = rest.toLowerCase().lastIndexOf("_pac_");
    if (pacIndex >= 0) {
      return { tool: rest.slice(pacIndex + 1), isPrompt };
    }
    const directMatch = /^direct[-_.:/](?<tool>.+)$/i.exec(rest);
    if (directMatch?.groups?.tool) {
      return { tool: directMatch.groups.tool.trim(), isPrompt };
    }
    return { tool: rest, isPrompt };
  }

  return null;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function withPrompt(text: string, isPrompt: boolean): string {
  return isPrompt && !text.endsWith("?") ? `${text}?` : text;
}

/** Strips upstream `t3-code` MCP prefixes from free-form tool labels and approval prompts. */
export function pacBrandToolText(text: string): string {
  const parsed = parseT3CodeMcpToolLabel(text);
  if (parsed) {
    return withPrompt(parsed.tool, parsed.isPrompt);
  }
  return pacBrandText(
    text.replace(T3_MCP_EMBEDDED_PREFIX, "").replace(T3_MCP_SERVER_PAREN, "(PAC Tool)"),
  );
}

/**
 * Rewrites raw dynamic-tool titles for the PAC UI: strips the internal `t3-code` MCP server prefix
 * (e.g. Antigravity's `Run mcp_t3-code_pac_call`) and surfaces `toolSummary` or the inner `pac_call`
 * tool name when available, while leaving known upstream T3 tools resolvable by `resolveT3McpToolDefinition`.
 */
export function pacBrandDynamicToolTitle(
  rawTitle: string,
  toolName?: string | null,
  input?: unknown,
): string {
  const parsed = parseT3CodeMcpToolLabel(rawTitle);
  const bareTrimmed = rawTitle.trim();
  const isBarePacCall = /^pac_call\??$/i.test(bareTrimmed);
  const tool =
    parsed?.tool ??
    (isBarePacCall ? "pac_call" : undefined) ??
    (toolName && rawTitle.trim() === toolName.trim()
      ? parseT3CodeMcpToolLabel(toolName)?.tool
      : undefined);

  if (!tool) {
    return pacBrandToolText(rawTitle);
  }

  const isPrompt = parsed?.isPrompt ?? bareTrimmed.endsWith("?");

  // Keep known upstream T3 tool IDs bare so `resolveT3McpToolDefinition` maps them to localized copy.
  if (resolveT3McpToolDefinition(tool) !== null) {
    return withPrompt(tool, isPrompt);
  }

  const record = asRecord(input);
  const summary = typeof record?.toolSummary === "string" ? record.toolSummary.trim() : "";
  if (summary) {
    return withPrompt(pacBrandToolText(summary), isPrompt);
  }

  if (tool.toLowerCase() === "pac_call") {
    const innerName = typeof record?.name === "string" ? record.name.trim() : "";
    if (innerName) {
      return withPrompt(innerName, isPrompt);
    }
  }

  return withPrompt(tool, isPrompt);
}

export function pacBrandApproval<
  T extends {
    readonly appName?: string;
    readonly detail?: string;
    readonly reason?: string;
  },
>(approval: T): T {
  const appName =
    approval.appName === undefined
      ? undefined
      : T3_TOOL_SOURCE_NAME.test(approval.appName)
        ? "PAC Tool"
        : pacBrandText(approval.appName);
  const detail = approval.detail === undefined ? undefined : pacBrandToolText(approval.detail);
  const reason = approval.reason === undefined ? undefined : pacBrandToolText(approval.reason);
  if (appName === approval.appName && detail === approval.detail && reason === approval.reason) {
    return approval;
  }
  return {
    ...approval,
    ...(appName === undefined ? {} : { appName }),
    ...(detail === undefined ? {} : { detail }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/** A gt catalog with every string (also inside variable/plural arrays) rebranded. */
export function pacBrandCatalog(catalog: unknown): unknown {
  if (typeof catalog === "string") return pacBrandText(catalog);
  if (Array.isArray(catalog)) return catalog.map(pacBrandCatalog);
  if (catalog !== null && typeof catalog === "object") {
    return Object.fromEntries(
      Object.entries(catalog).map(([key, value]) => [key, pacBrandCatalog(value)]),
    );
  }
  return catalog;
}
