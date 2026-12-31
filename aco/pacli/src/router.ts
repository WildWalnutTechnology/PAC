// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Pi extension, outside Effect.
/**
 * PAC Router as a Pi model provider: the PAC models billed to this computer's account, reached with
 * the runtime credential in /etc/pac/runtime.env (or PAC_ROUTER_URL + PAC_ROUTER_API_KEY). A model
 * the router lists with `agent` capabilities speaks its native streaming protocol through Pi's own
 * drivers (`anthropic-messages` on /v1/messages, `openai-responses` on /v1/responses, or
 * `openai-completions` on /v1/chat/completions) with prompt caching, thinking replay and Base64
 * vision. Any older/non-agent model falls back to text chat with <pac_tool_call>.
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { agentDir } from "./host.ts";
import { cliMessage, upstreamFailure } from "./locale.ts";
import {
  type AnthropicMessagesCompat,
  type AssistantMessage,
  type AssistantMessageEventStream,
  calculateCost,
  collapseSystemMessages,
  createAssistantMessageEventStream,
  getCurrentSystemPrompt,
  getCurrentTools,
  type JsonObject,
  type Message,
  type Model,
  type ModelCostTier,
  type ModelInputLimits,
  type ModelInputModality,
  type ModelPromptCache,
  type OpenAICompletionsCompat,
  type OpenAIResponsesCompat,
  type SimpleStreamOptions,
  type Tool,
  type ToolResultMessage,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  anthropicMessagesApi,
  openAICompletionsApi,
  openAIResponsesApi,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROVIDER_ID = "pac-router";
const API_ID = "pac-router-chat";
const MAX_GATEWAY_INPUT_BYTES = 95_500; // Legacy short-chat limit is 96,000 bytes
const MAX_AGENT_REQUEST_BYTES = 6_000_000; // Native Agent routes accept up to 6 MiB
const MAX_GATEWAY_OUTPUT_TOKENS = 32_768;
const DEFAULT_CONTEXT_WINDOW = 24_000;
const DEFAULT_MAX_TOKENS = 16_384;
const DEFAULT_AGENT_MAX_TOKENS = 8_192;
const REASONING_AGENT_MAX_TOKENS = 16_384;
const MAX_SINGLE_TOOL_RESULT_CHARS = 24_000;
const MAX_AGENT_TOOL_RESULT_CHARS = 64_000;
const AGENT_TOOL_RESULT_HEAD_CHARS = 44_000;
const AGENT_TOOL_RESULT_TAIL_CHARS = 16_000;
const PROCESS_CACHE_SESSION_ID = `pacli_${crypto.randomBytes(12).toString("hex")}`;

export type NativeAgentApi = "anthropic-messages" | "openai-responses" | "openai-completions";

export interface GatewayRates {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
}

interface RouterEndpoint {
  base: string;
  token: string;
  source: "env" | "runtime";
}

export interface GatewayModelRow {
  reasoningEfforts?: string[];
  id: string;
  kind?: string;
  available?: boolean;
  tier?: "standard" | "award";
  discountRatio?: number;
  queueNotice?: "budget_route" | "long_queue";
  minOutputTokens?: number;
  usdPerMillion?: GatewayRates;
  long?: {
    above?: number;
    usdPerMillion?: GatewayRates;
  };
  family?: string;
  /** Present when the router serves this model with native tools, streaming and a long prompt. */
  agent?: {
    api?: NativeAgentApi;
    contextTokens?: number;
    outputTokens?: number;
    vision?: boolean;
    cacheWrite?: boolean;
  };
}

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface ParsedToolCall {
  id: string;
  name: string;
  arguments: JsonObject;
}

const minOutputByModel = new Map<string, number>();
const agentModels = new Set<string>();
const agentApiByModel = new Map<string, NativeAgentApi>();

/** What the router's Chat Completions agent requests accept. */
const AGENT_COMPAT: OpenAICompletionsCompat = {
  supportsStore: false,
  supportsDeveloperRole: false,
  supportsReasoningEffort: true,
  supportsUsageInStreaming: true,
  supportsStrictMode: false,
  supportsLongCacheRetention: false,
  promptCacheKeyMode: "enabled",
  maxTokensField: "max_tokens",
  thinkingFormat: "openai",
};

/** Native Anthropic Messages (/v1/messages) settings verified against PAC Router & ModelFlare. */
const ANTHROPIC_AGENT_COMPAT: AnthropicMessagesCompat = {
  forceAdaptiveThinking: true,
  supportsLongCacheRetention: false,
  supportsTemperature: false,
  supportsMidConvoSystemMessages: false,
  supportsMidConvoToolChanges: false,
  supportsMidConvoEffort: false,
  supportsMessageThreads: false,
  supportsCacheControlOnTools: true,
  supportsEagerToolInputStreaming: true,
};

/** Native OpenAI Responses (/v1/responses) settings verified against PAC Router & ModelFlare. */
const RESPONSES_AGENT_COMPAT: OpenAIResponsesCompat = {
  supportsDeveloperRole: true,
  supportsMidConvoSystemMessages: false,
  supportsLongCacheRetention: false,
  supportsStrictMode: false,
  supportsOpenAIGrammarTools: false,
  supportsAdditionalTools: false,
  supportsToolSearch: false,
  supportsExplicitPromptCacheMode: false,
  supportsMidConvoEffort: false,
  supportsMaxOutputTokens: true,
  promptCacheKeyMode: "enabled",
};

function completionsCompatFor(modelId: string): OpenAICompletionsCompat {
  const replayReasoning =
    modelId.startsWith("deepseek-") || modelId.startsWith("kimi-") || modelId.startsWith("glm-");
  return replayReasoning
    ? { ...AGENT_COMPAT, requiresReasoningContentOnAssistantMessages: true }
    : AGENT_COMPAT;
}

function parseEnvFile(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return out;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)=(.*)$/.exec(line);
    if (match) {
      out[match[1]!] = match[2]!
        .trim()
        .replace(/^'(.*)'$/, "$1")
        .replace(/^"(.*)"$/, "$1");
    }
  }
  return out;
}

function resolveEndpoint(env: NodeJS.ProcessEnv = process.env): RouterEndpoint | undefined {
  const explicitUrl = env.PAC_ROUTER_URL?.trim();
  const explicitKey = env.PAC_ROUTER_API_KEY?.trim();
  if (explicitUrl && explicitKey) {
    return {
      base: explicitUrl.replace(/\/+$/, ""),
      token: explicitKey,
      source: "env",
    };
  }

  const envFiles = env.PAC_RUNTIME_ENV_FILE
    ? [env.PAC_RUNTIME_ENV_FILE]
    : ["/etc/pac/runtime.env", "/etc/pac/agent.env"];
  const fileEnv = Object.assign({}, ...envFiles.map(parseEnvFile).reverse());

  const controlPlaneUrl = env.PAC_CONTROL_PLANE_URL?.trim() || fileEnv.PAC_CONTROL_PLANE_URL;
  const serverId = env.PAC_SERVER_ID?.trim() || fileEnv.PAC_SERVER_ID;
  const rawToken =
    env.PAC_RUNTIME_TOKEN?.trim() || fileEnv.PAC_RUNTIME_TOKEN || fileEnv.PAC_REGISTRATION_TOKEN;

  if (!controlPlaneUrl || !serverId || !rawToken) return undefined;
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(serverId)) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(controlPlaneUrl);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== "https:") return undefined;

  const base = `${parsed.origin}/api/runtime/llm/${serverId}/v1`;
  const token = crypto
    .createHmac("sha256", rawToken)
    .update(`pac-llm-v1:${serverId}`)
    .digest("hex");

  return { base, token, source: "runtime" };
}

function defaultMinOutput(modelId: string): number {
  const known = minOutputByModel.get(modelId);
  if (known !== undefined) return known;
  if (modelId.startsWith("grok-")) return 512;
  if (modelId.startsWith("gpt-")) return 16;
  return 1;
}

const piLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;

function isNativeAgentApi(value: unknown): value is NativeAgentApi {
  return (
    value === "anthropic-messages" ||
    value === "openai-responses" ||
    value === "openai-completions"
  );
}

export function toPiModel(row: GatewayModelRow) {
  const allowed = new Set(Array.isArray(row.reasoningEfforts) ? row.reasoningEfforts : []);
  const thinkingLevelMap = Object.fromEntries(
    piLevels.map((level) => {
      const wire = level === "off" ? "none" : level;
      return [level, allowed.has(wire) ? wire : null];
    }),
  );
  const minOut =
    typeof row.minOutputTokens === "number" && row.minOutputTokens >= 1
      ? row.minOutputTokens
      : defaultMinOutput(row.id);
  minOutputByModel.set(row.id, minOut);
  const contextTokens = row.agent?.contextTokens;
  const outputTokens = row.agent?.outputTokens;
  const agent = typeof contextTokens === "number" && contextTokens >= DEFAULT_CONTEXT_WINDOW;
  const nativeApi: NativeAgentApi = isNativeAgentApi(row.agent?.api)
    ? row.agent.api
    : "openai-completions";
  if (agent) {
    agentModels.add(row.id);
    agentApiByModel.set(row.id, nativeApi);
  } else {
    agentModels.delete(row.id);
    agentApiByModel.delete(row.id);
  }

  const vision = agent && row.agent?.vision === true;
  const input: ModelInputModality[] = vision ? ["text", "image"] : ["text"];
  const baseInput = row.usdPerMillion?.input ?? 0;
  const baseOutput = row.usdPerMillion?.output ?? 0;
  const baseCacheRead = row.usdPerMillion?.cacheRead ?? 0;
  const baseCacheWrite = row.usdPerMillion?.cacheWrite ?? 0;
  const tiers: ModelCostTier[] | undefined =
    typeof row.long?.above === "number" && row.long.above > 0 && row.long.usdPerMillion
      ? [
          {
            inputTokensAbove: row.long.above,
            input: row.long.usdPerMillion.input ?? baseInput,
            output: row.long.usdPerMillion.output ?? baseOutput,
            cacheRead: row.long.usdPerMillion.cacheRead ?? baseCacheRead,
            cacheWrite: row.long.usdPerMillion.cacheWrite ?? baseCacheWrite,
          },
        ]
      : undefined;

  const hasExplicitCache =
    agent &&
    (nativeApi === "anthropic-messages" || row.agent?.cacheWrite === true || baseCacheWrite > 0);
  const promptCache: ModelPromptCache | undefined = hasExplicitCache ? { short: 300 } : undefined;
  const inputLimits: ModelInputLimits | undefined = agent
    ? {
        maxRequestBytes: MAX_AGENT_REQUEST_BYTES,
        ...(vision
          ? {
              images: {
                maxPerRequest: 6,
                resize: {
                  maxWidth: 1568,
                  maxHeight: 1568,
                  maxBytes: 1_500_000,
                  jpegQuality: 82,
                },
              },
            }
          : {}),
      }
    : undefined;

  return {
    type: "chat" as const,
    id: row.id,
    name: row.family ? `${row.id} (${row.family})` : row.id,
    reasoning: Object.values(thinkingLevelMap).some(Boolean),
    thinkingLevelMap,
    input,
    ...(inputLimits ? { inputLimits } : {}),
    cost: {
      input: baseInput,
      output: baseOutput,
      cacheRead: baseCacheRead,
      cacheWrite: baseCacheWrite,
      ...(tiers ? { tiers } : {}),
    },
    ...(promptCache ? { promptCache } : {}),
    contextWindow: agent ? contextTokens : DEFAULT_CONTEXT_WINDOW,
    maxTokens:
      agent && typeof outputTokens === "number" && outputTokens >= minOut
        ? Math.min(MAX_GATEWAY_OUTPUT_TOKENS, outputTokens)
        : DEFAULT_MAX_TOKENS,
  };
}

const FALLBACK_MODELS = [
  toPiModel({ id: "claude-sonnet-5-5", usdPerMillion: { input: 2, output: 10, cacheRead: 0.1 } }),
  toPiModel({ id: "claude-opus-5-5", usdPerMillion: { input: 4, output: 20, cacheRead: 0.2 } }),
  toPiModel({ id: "claude-sonnet-5-6", usdPerMillion: { input: 2, output: 10, cacheRead: 0.1 } }),
  toPiModel({ id: "claude-opus-5-6", usdPerMillion: { input: 4, output: 20, cacheRead: 0.2 } }),
  toPiModel({
    id: "claude-haiku-5-5",
    usdPerMillion: { input: 0.1, output: 0.5, cacheRead: 0.01 },
  }),
  toPiModel({
    id: "deepseek-v4.1-flash",
    usdPerMillion: { input: 0.15, output: 0.6, cacheRead: 0.003 },
  }),
  toPiModel({
    id: "deepseek-v4-pro",
    usdPerMillion: { input: 0.66, output: 1.98, cacheRead: 0.022 },
  }),
  toPiModel({
    id: "gpt-6.2-sol",
    minOutputTokens: 16,
    usdPerMillion: { input: 2, output: 10, cacheRead: 0.1 },
  }),
  toPiModel({
    id: "gemini-4-hydrogen",
    usdPerMillion: { input: 1.5, output: 7.5, cacheRead: 0.075 },
  }),
];

async function fetchGatewayModels(signal?: AbortSignal) {
  const endpoint = resolveEndpoint();
  if (!endpoint) return FALLBACK_MODELS;
  const timeoutSignal = AbortSignal.timeout(6000);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const res = await fetch(`${endpoint.base}/models`, {
    method: "GET",
    headers: { authorization: `Bearer ${endpoint.token}` },
    cache: "no-store",
    signal: combinedSignal,
  });
  if (!res.ok) {
    throw new Error(cliMessage("modelLoad", { status: res.status }));
  }
  const body = (await res.json()) as { data?: GatewayModelRow[] };
  const chatRows = (body.data ?? []).filter(
    (row): row is GatewayModelRow =>
      typeof row?.id === "string" &&
      row.available !== false &&
      (row.kind === undefined || row.kind === "chat"),
  );
  // An empty live directory can be intentional (all routes paused). Never
  // turn it into a list of orderable offline profiles or default to Award.
  return chatRows
    .sort((a, b) => Number(a.id.endsWith("-award")) - Number(b.id.endsWith("-award")))
    .map(toPiModel);
}

function buildToolProtocolPrompt(tools: readonly Tool[]): string {
  if (tools.length === 0) return "";
  const specs = tools.map((tool) => {
    const desc = (tool.description ?? "").replace(/\s+/g, " ").trim().slice(0, 320);
    const params = JSON.stringify(tool.parameters ?? { type: "object", properties: {} });
    return `- ${tool.name}: ${desc}\n  parameters: ${params}`;
  });
  return [
    "",
    "## Tool Calling Protocol",
    "You have access to the following tools. Whenever you need to invoke one or more tools, output XML blocks in this exact format:",
    "<pac_tool_call>",
    '{"name": "tool_name", "arguments": {"param": "value"}}',
    "</pac_tool_call>",
    "",
    "Rules:",
    '1. Inside <pac_tool_call>...</pac_tool_call>, output ONLY valid JSON with keys "name" and "arguments" (an object). Do NOT wrap it in markdown code fences.',
    "2. You may emit multiple <pac_tool_call> blocks in one turn if multiple independent tool calls are needed.",
    "3. After emitting <pac_tool_call> block(s), stop and wait for the user message containing <pac_tool_result>...</pac_tool_result>. Never fabricate tool results.",
    "4. When you do not need to call any tool, respond normally in plain text without <pac_tool_call> tags.",
    "",
    "Available tools:",
    ...specs,
  ].join("\n");
}

function extractTextFromContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const b = block as Record<string, unknown>;
    if (b.type === "text" && typeof b.text === "string") {
      parts.push(b.text);
    } else if (b.type === "image") {
      parts.push("[image omitted: PAC Router text endpoint supports text only]");
    }
  }
  return parts.join("\n");
}

function truncateToolResult(text: string): string {
  if (text.length <= MAX_SINGLE_TOOL_RESULT_CHARS) return text;
  const head = text.slice(0, Math.floor(MAX_SINGLE_TOOL_RESULT_CHARS * 0.7));
  const tail = text.slice(-Math.floor(MAX_SINGLE_TOOL_RESULT_CHARS * 0.25));
  const omitted = text.length - head.length - tail.length;
  return `${head}\n\n... [${omitted} characters truncated for PAC Router 96KB limit] ...\n\n${tail}`;
}

function convertMessages(
  messages: readonly Message[],
  systemPrompt: string | undefined,
  tools: readonly Tool[],
): ChatMessage[] {
  const out: ChatMessage[] = [];
  const combinedSystem = [systemPrompt?.trim() ?? "", buildToolProtocolPrompt(tools)]
    .filter(Boolean)
    .join("\n\n");
  if (combinedSystem) {
    out.push({ role: "system", content: combinedSystem });
  }

  for (let i = 0; i < messages.length; i++) {
    const msg = messages[i]!;
    if (msg.role === "user") {
      const text = extractTextFromContent(msg.content).trim();
      if (text) {
        out.push({ role: "user", content: text });
      }
    } else if (msg.role === "assistant") {
      const parts: string[] = [];
      for (const block of msg.content) {
        if (block.type === "text" && block.text.trim()) {
          parts.push(block.text.trim());
        } else if (block.type === "toolCall") {
          const payload = JSON.stringify({
            name: block.name,
            arguments: block.arguments ?? {},
          });
          parts.push(`<pac_tool_call>\n${payload}\n</pac_tool_call>`);
        }
      }
      const joined = parts.join("\n\n").trim();
      if (joined) {
        out.push({ role: "assistant", content: joined });
      }
    } else if (msg.role === "toolResult") {
      const resultBlocks: string[] = [];
      let j = i;
      while (j < messages.length && messages[j]!.role === "toolResult") {
        const tr = messages[j] as ToolResultMessage;
        const rawText = extractTextFromContent(tr.content);
        const body = truncateToolResult(rawText || "(empty result)");
        resultBlocks.push(
          `<pac_tool_result name="${tr.toolName}" call_id="${tr.toolCallId}" is_error="${tr.isError ? "true" : "false"}">\n${body}\n</pac_tool_result>`,
        );
        j++;
      }
      i = j - 1;
      if (resultBlocks.length > 0) {
        out.push({ role: "user", content: resultBlocks.join("\n\n") });
      }
    }
  }

  // Merge adjacent messages with the same non-system role to keep message count compact
  const merged: ChatMessage[] = [];
  for (const msg of out) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === msg.role && msg.role !== "system") {
      prev.content = `${prev.content}\n\n${msg.content}`;
    } else {
      merged.push({ role: msg.role, content: msg.content || " " });
    }
  }

  return merged;
}

function estimateGatewayInputBytes(messages: readonly ChatMessage[]): number {
  const encoder = new TextEncoder();
  let total = 256;
  for (const msg of messages) {
    total += encoder.encode(msg.content).byteLength + 64;
  }
  return total;
}

/** A bare name the model shortened (pac_app_list for mcp__aco__pac_app_list), when only one tool fits. */
function resolveToolName(name: string, allowedTools: ReadonlySet<string>): string | undefined {
  if (allowedTools.has(name)) return name;
  const matches = [...allowedTools].filter((tool) => tool.endsWith(`__${name}`));
  return matches.length === 1 ? matches[0] : undefined;
}

// Some models write their own <tool_call> tag instead of <pac_tool_call>.
const TOOL_CALL_BLOCK = /<(pac_tool_call|tool_call)>\s*([\s\S]*?)\s*<\/\1>/g;

export function parseAssistantOutput(
  raw: string,
  allowedTools: ReadonlySet<string>,
): { text: string; toolCalls: ParsedToolCall[] } {
  if (allowedTools.size === 0 || !/<(?:pac_)?tool_call>/.test(raw)) {
    return { text: raw, toolCalls: [] };
  }

  const toolCalls: ParsedToolCall[] = [];
  const textSegments: string[] = [];
  const regex = new RegExp(TOOL_CALL_BLOCK);
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let seq = 0;

  while ((match = regex.exec(raw)) !== null) {
    const before = raw.slice(lastIndex, match.index);
    if (before.trim()) textSegments.push(before.trim());

    let inner = match[2]!.trim();
    const fenceMatch = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(inner);
    if (fenceMatch) inner = fenceMatch[1]!.trim();

    let parsed: unknown;
    try {
      parsed = JSON.parse(inner);
    } catch {
      parsed = null;
    }

    if (
      parsed &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      typeof (parsed as Record<string, unknown>).name === "string"
    ) {
      const obj = parsed as Record<string, unknown>;
      const name = resolveToolName((obj.name as string).trim(), allowedTools);
      const args =
        obj.arguments && typeof obj.arguments === "object" && !Array.isArray(obj.arguments)
          ? (obj.arguments as JsonObject)
          : {};
      if (name) {
        seq += 1;
        toolCalls.push({
          id: `call_pac_${Date.now().toString(36)}_${seq}`,
          name,
          arguments: args,
        });
        lastIndex = regex.lastIndex;
        continue;
      }
    }

    // Malformed tool call: preserve as text rather than dropping it
    textSegments.push(match[0]);
    lastIndex = regex.lastIndex;
  }

  const trailing = raw.slice(lastIndex);
  if (trailing.trim()) textSegments.push(trailing.trim());

  return {
    text: textSegments.join("\n\n").trim(),
    toolCalls,
  };
}

function compareByName<T extends { name: string }>(a: T, b: T): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

const SPILL_TTL_MS = 24 * 60 * 60 * 1000;
let lastSpillPruneAt = 0;

function pruneStaleSpills(spillRoot: string) {
  const now = Date.now();
  if (now - lastSpillPruneAt < 10 * 60 * 1000) return;
  lastSpillPruneAt = now;
  try {
    for (const entry of fs.readdirSync(spillRoot)) {
      if (!entry.startsWith("tool-") || !entry.endsWith(".txt")) continue;
      const full = path.join(spillRoot, entry);
      const stat = fs.statSync(full);
      if (now - stat.mtimeMs > SPILL_TTL_MS) fs.rmSync(full, { force: true });
    }
  } catch {
    // Best-effort cleanup.
  }
}

/**
 * Prepare a transcript for native Agent calls without invalidating prompt caches:
 * 1. Sort tool declarations deterministically by name so dynamic/MCP registration order never jitters.
 * 2. Spill oversized toolResult blocks (>64 KB) to user-private disk (0700/0600) using a deterministic
 *    content hash so subsequent turns replay byte-identical truncated text and keep prefix caches intact.
 */
export function prepareAgentTranscript(
  context: TranscriptContext,
  spillRoot: string = path.join(agentDir(process.env), "tmp", "tool-outputs"),
): TranscriptContext {
  let changed = false;
  const messages = context.messages.map((msg) => {
    if (msg.role === "system") {
      let nextAdded = msg.toolsAdded;
      let nextRemoved = msg.toolsRemoved;
      if (nextAdded && nextAdded.length > 1) {
        const sorted = [...nextAdded].sort(compareByName);
        if (sorted.some((tool, i) => tool !== nextAdded![i])) {
          nextAdded = sorted;
          changed = true;
        }
      }
      if (nextRemoved && nextRemoved.length > 1) {
        const sorted = [...nextRemoved].sort(compareByName);
        if (sorted.some((tool, i) => tool !== nextRemoved![i])) {
          nextRemoved = sorted;
          changed = true;
        }
      }
      if (nextAdded !== msg.toolsAdded || nextRemoved !== msg.toolsRemoved) {
        return {
          ...msg,
          ...(nextAdded ? { toolsAdded: nextAdded } : {}),
          ...(nextRemoved ? { toolsRemoved: nextRemoved } : {}),
        };
      }
      return msg;
    }

    if (msg.role === "toolResult") {
      let blockChanged = false;
      const nextContent = msg.content.map((block) => {
        if (block.type !== "text" || block.text.length <= MAX_AGENT_TOOL_RESULT_CHARS) {
          return block;
        }
        blockChanged = true;
        const hash = crypto
          .createHash("sha256")
          .update(`${msg.toolCallId}\0${block.text}`)
          .digest("hex")
          .slice(0, 16);
        const spillFile = path.join(spillRoot, `tool-${hash}.txt`);
        try {
          fs.mkdirSync(spillRoot, { recursive: true, mode: 0o700 });
          fs.chmodSync(spillRoot, 0o700);
          pruneStaleSpills(spillRoot);
          if (!fs.existsSync(spillFile)) {
            fs.writeFileSync(spillFile, block.text, { encoding: "utf8", mode: 0o600 });
          }
        } catch {
          // Best-effort spill; still truncate deterministically if storage is read-only.
        }
        const head = block.text.slice(0, AGENT_TOOL_RESULT_HEAD_CHARS);
        const tail = block.text.slice(-AGENT_TOOL_RESULT_TAIL_CHARS);
        const omitted = block.text.length - head.length - tail.length;
        return {
          ...block,
          text: `${head}\n\n... [${omitted} characters omitted to protect context window; full output saved at ${spillFile}] ...\n\n${tail}`,
        };
      });
      if (blockChanged) {
        changed = true;
        return { ...msg, content: nextContent };
      }
    }

    return msg;
  });

  return changed ? { ...context, messages } : context;
}

/**
 * Honor explicit caller maxTokens (such as maxTokens: 1 during 5-minute cache warming), otherwise
 * pick an adaptive output cap (8K standard, 16K for high/xhigh/max reasoning) so output reservation
 * holds stay compact without truncating deep reasoning turns.
 */
export function adaptiveAgentMaxTokens(
  model: Pick<Model<typeof API_ID>, "id" | "maxTokens">,
  options?: SimpleStreamOptions,
): number {
  const minOut = defaultMinOutput(model.id);
  const modelCap = Math.min(MAX_GATEWAY_OUTPUT_TOKENS, model.maxTokens || MAX_GATEWAY_OUTPUT_TOKENS);
  if (typeof options?.maxTokens === "number" && Number.isFinite(options.maxTokens)) {
    return Math.min(modelCap, Math.max(minOut, Math.floor(options.maxTokens)));
  }
  const deepReasoning =
    options?.reasoning === "high" ||
    options?.reasoning === "xhigh" ||
    options?.reasoning === "max";
  const adaptive = deepReasoning ? REASONING_AGENT_MAX_TOKENS : DEFAULT_AGENT_MAX_TOKENS;
  return Math.min(modelCap, Math.max(minOut, adaptive));
}

/**
 * Native multi-protocol Agent streaming. Dispatches each model family to its native Pi driver:
 * - Claude (`anthropic-messages`) -> POST /v1/messages (prompt cache read/write, signed thinking, vision)
 * - GPT (`openai-responses`) -> POST /v1/responses (encrypted reasoning items, prompt_cache_key, vision)
 * - Gemini / Grok / Kimi / DeepSeek / GLM / Qwen (`openai-completions`) -> POST /v1/chat/completions
 */
function streamAgent(
  model: Model<typeof API_ID>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  const stream = createAssistantMessageEventStream();
  (async () => {
    try {
      const endpoint = resolveEndpoint();
      if (!endpoint) {
        throw new Error(cliMessage("unconfigured"));
      }
      const prepared = prepareAgentTranscript(context);
      const maxTokens = adaptiveAgentMaxTokens(model, options);
      // PAC Router rejects arbitrary temperature overrides; strip temperature while keeping all stream hooks.
      const { temperature: _ignoredTemperature, ...cleanOptions } = options ?? {};
      const streamOptions: SimpleStreamOptions = {
        ...cleanOptions,
        apiKey: endpoint.token,
        // A lost response can still be billable. Only the gateway knows
        // whether a rejected request is safe to send to the next group.
        maxRetries: 0,
        ...(/^claude-.+-award$/u.test(model.id) && cleanOptions.timeoutMs == null
          ? { timeoutMs: 660_000 }
          : {}),
        maxTokens,
        sessionId: cleanOptions.sessionId ?? PROCESS_CACHE_SESSION_ID,
      };
      const nativeApi = agentApiByModel.get(model.id) ?? "openai-completions";

      let inner: AssistantMessageEventStream;
      if (nativeApi === "anthropic-messages") {
        inner = anthropicMessagesApi().streamSimple(
          {
            ...model,
            api: "anthropic-messages",
            baseUrl: endpoint.base.replace(/\/v1$/, ""),
            compat: ANTHROPIC_AGENT_COMPAT,
          } as unknown as Model<"anthropic-messages">,
          prepared,
          streamOptions,
        );
      } else if (nativeApi === "openai-responses") {
        inner = openAIResponsesApi().streamSimple(
          {
            ...model,
            api: "openai-responses",
            baseUrl: endpoint.base,
            compat: RESPONSES_AGENT_COMPAT,
          } as unknown as Model<"openai-responses">,
          prepared,
          streamOptions,
        );
      } else {
        inner = openAICompletionsApi().streamSimple(
          {
            ...model,
            api: "openai-completions",
            baseUrl: endpoint.base,
            compat: completionsCompatFor(model.id),
          } as unknown as Model<"openai-completions">,
          prepared,
          streamOptions,
        );
      }

      for await (const event of inner) {
        // Pi classifies retries by message and drops the failed turn before executing tools.
        if (event.type === "error" && event.reason === "error") {
          const code = event.error.errorMessage;
          if (code === "upstream_error" || code === "route_unavailable") {
            stream.push({
              ...event,
              error: { ...event.error, errorMessage: upstreamFailure(code) },
            });
            continue;
          }
        }
        stream.push(event);
      }
      stream.end();
    } catch (error) {
      stream.push({
        type: "error",
        reason: options?.signal?.aborted ? "aborted" : "error",
        error: {
          role: "assistant",
          content: [],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: options?.signal?.aborted ? "aborted" : "error",
          errorMessage: error instanceof Error ? error.message : String(error),
          timestamp: Date.now(),
        },
      });
      stream.end();
    }
  })();
  return stream;
}

function streamPacRouter(
  model: Model<typeof API_ID>,
  context: TranscriptContext,
  options?: SimpleStreamOptions,
): AssistantMessageEventStream {
  if (agentModels.has(model.id)) return streamAgent(model, context, options);
  const stream = createAssistantMessageEventStream();
  const transcript = collapseSystemMessages(context);
  const systemPrompt = getCurrentSystemPrompt(transcript.messages);
  const tools = getCurrentTools(transcript.messages);

  (async () => {
    const output: AssistantMessage = {
      role: "assistant",
      content: [],
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "pending",
      timestamp: Date.now(),
    };

    try {
      const endpoint = resolveEndpoint();
      if (!endpoint) {
        throw new Error(cliMessage("unconfigured"));
      }

      const messages = convertMessages(transcript.messages, systemPrompt, tools);
      if (messages.length === 0) {
        throw new Error(cliMessage("empty"));
      }
      if (messages.length > 256) {
        throw new Error("context_length_exceeded: " + cliMessage("tooMany"));
      }
      const estimatedBytes = estimateGatewayInputBytes(messages);
      if (estimatedBytes > MAX_GATEWAY_INPUT_BYTES) {
        throw new Error(
          "context_length_exceeded: " + cliMessage("tooLarge", { bytes: estimatedBytes }),
        );
      }

      const minOut = defaultMinOutput(model.id);
      const requestedMax = options?.maxTokens ?? Math.min(model.maxTokens || 4096, 4096);
      const maxTokens = Math.min(
        MAX_GATEWAY_OUTPUT_TOKENS,
        Math.max(minOut, Math.floor(requestedMax)),
      );

      let payload: Record<string, unknown> = {
        model: model.id,
        messages,
        max_tokens: maxTokens,
      };

      if (model.reasoning) {
        // Pi omits reasoning for Off. Do not silently enable a higher tier.
        const level = options?.reasoning ?? "off";
        const effort = model.thinkingLevelMap?.[level];
        if (!effort) throw new Error(cliMessage("reasoning", { level }));
        payload.reasoning_effort = effort;
      }

      if (options?.onPayload) {
        const replaced = await options.onPayload(payload, model);
        if (replaced && typeof replaced === "object") {
          payload = replaced as Record<string, unknown>;
        }
      }

      const timeoutSignal = AbortSignal.timeout(
        /^claude-.+-award$/u.test(model.id) ? 660_000 : 120_000,
      );
      const fetchSignal = options?.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;

      const res = await fetch(`${endpoint.base}/chat/completions`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${endpoint.token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
        cache: "no-store",
        signal: fetchSignal,
      });

      await options?.onResponse?.(
        { status: res.status, headers: Object.fromEntries(res.headers) },
        model,
      );

      if (!res.ok) {
        let detail = "";
        try {
          detail = (await res.text()).slice(0, 300);
        } catch {
          detail = "";
        }
        if (res.status === 402) {
          throw new Error(cliMessage("credit"));
        }
        if (res.status === 401 || res.status === 403) {
          throw new Error(cliMessage("auth", { status: res.status }));
        }
        if (res.status === 429) {
          throw new Error(cliMessage("limit"));
        }
        throw new Error(cliMessage("failed", { status: res.status }) + (detail ? ": " + detail : ""));
      }

      const data = (await res.json()) as {
        choices?: Array<{
          finish_reason?: string;
          message?: { content?: string };
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
        };
      };

      await options?.onProviderStreamEvent?.(data, model);

      if (options?.signal?.aborted) {
        throw new Error(cliMessage("aborted"));
      }

      stream.push({ type: "start", partial: output });

      const rawContent = data.choices?.[0]?.message?.content ?? "";
      const finishReason = data.choices?.[0]?.finish_reason ?? "stop";
      const allowedToolNames = new Set(tools.map((t) => t.name));
      const { text, toolCalls } = parseAssistantOutput(rawContent, allowedToolNames);

      if (text) {
        const idx = output.content.length;
        output.content.push({ type: "text", text: "" });
        stream.push({ type: "text_start", contentIndex: idx, partial: output });
        (output.content[idx] as { type: "text"; text: string }).text = text;
        stream.push({ type: "text_delta", contentIndex: idx, delta: text, partial: output });
        stream.push({ type: "text_end", contentIndex: idx, content: text, partial: output });
      }

      for (const tc of toolCalls) {
        const idx = output.content.length;
        const block = {
          type: "toolCall" as const,
          id: tc.id,
          name: tc.name,
          arguments: tc.arguments,
        };
        output.content.push(block);
        stream.push({ type: "toolcall_start", contentIndex: idx, partial: output });
        const argsJson = JSON.stringify(tc.arguments);
        stream.push({
          type: "toolcall_delta",
          contentIndex: idx,
          delta: argsJson,
          partial: output,
        });
        stream.push({ type: "toolcall_end", contentIndex: idx, toolCall: block, partial: output });
      }

      const promptTokens = data.usage?.prompt_tokens ?? 0;
      const cachedTokens = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
      const outputTokens = data.usage?.completion_tokens ?? 0;
      output.usage.input = Math.max(0, promptTokens - cachedTokens);
      output.usage.cacheRead = cachedTokens;
      output.usage.cacheWrite = 0;
      output.usage.output = outputTokens;
      output.usage.totalTokens = data.usage?.total_tokens ?? promptTokens + outputTokens;
      calculateCost(model, output.usage);

      output.stopReason =
        toolCalls.length > 0 ? "toolUse" : finishReason === "length" ? "length" : "stop";

      stream.push({ type: "done", reason: output.stopReason, message: output });
      stream.end();
    } catch (error) {
      output.stopReason = options?.signal?.aborted ? "aborted" : "error";
      output.errorMessage = error instanceof Error ? error.message : String(error);
      stream.push({ type: "error", reason: output.stopReason, error: output });
      stream.end();
    }
  })();

  return stream;
}

export default async function pacRouter(pi: ExtensionAPI) {
  let models = FALLBACK_MODELS;
  try {
    models = await fetchGatewayModels();
  } catch {
    // Fall back to static list if offline at startup
  }

  const endpoint = resolveEndpoint();

  // Pi requires a non-empty marker. streamPacRouter resolves real credentials per request.
  const managedProviderMarker = "pac-router-managed";
  pi.registerProvider(PROVIDER_ID, {
    name: "PAC Router",
    baseUrl: endpoint?.base ?? "https://www.pac.computer/api/runtime/llm",
    apiKey: managedProviderMarker,
    api: API_ID,
    models,
    refreshModels: async (ctx: { signal?: AbortSignal }) => {
      return await fetchGatewayModels(ctx?.signal);
    },
    // Pi types the handler for its own API union; this one serves only API_ID.
    streamSimple: streamPacRouter as unknown as NonNullable<
      Parameters<ExtensionAPI["registerProvider"]>[1]["streamSimple"]
    >,
  });
}
