import type { EverOSMessage } from "./everos.ts";
import { asksToForget, declinesMemory, looksLikeIssuedToken, looksSecret } from "./privacy.ts";

/** Strip engine-added MCP server prefixes so policy filters match the bare tool name. */
const MCP_TOOL_PREFIX = /^(?:mcp__.+?__|(?:mcp_)?(?:pac_[0-9a-f]{12}|agents)_{1,2})/iu;

export const normalizeToolName = (name: string) => name.replace(MCP_TOOL_PREFIX, "");

/** Tools that hand a credential to the agent, or that forget: the whole run stays out. */
const RUN_EXCLUDING_TOOL =
  /(?:^|[^a-z0-9_])(?:pac_vault_get|pac_vault_save|request_secret|read_secret|pac_memory_forget)(?![a-z0-9_])/iu;
/** Memory and vault tools whose own step must not feed back into EverOS. */
const SKIPPED_TOOL = /(?:^|[^a-z0-9_])pac_(?:memory|vault)_[a-z_]+/iu;
/** Generic callers name the tool they run in their input. */
const TOOL_CALLER = /(?:^|[^a-z0-9_])(?:pac_call|tool_call|call_tool)(?![a-z0-9_])/iu;

function parsed(payload: string): Record<string, unknown> | undefined {
  try {
    const item = JSON.parse(payload) as unknown;
    return item && typeof item === "object" && !Array.isArray(item)
      ? (item as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** The tool a dynamic step invoked, plus the tool named by a generic caller. Never its output. */
function invokedTool(type: string, item: Record<string, unknown> | undefined) {
  if (type !== "dynamic_tool" || !item) return "";
  const name = normalizeToolName(text(item.toolName));
  return TOOL_CALLER.test(name) ? name + " " + text(item.input).slice(0, 400) : name;
}

/**
 * A step that keeps its whole run out of memory: it fetched or stored a credential, forgot a
 * memory, or carries a token-shaped credential that a later step or the reply could repeat.
 * A labelled match such as `password: …` only drops that step; source code names those labels.
 */
export const unsafeToolPayload = (payload: string, type = "dynamic_tool") =>
  RUN_EXCLUDING_TOOL.test(invokedTool(type, parsed(payload))) || looksLikeIssuedToken(payload);
const USER_CHARACTERS = 4000;
const REPLY_CHARACTERS = 6000;
const TOOL_INPUT_CHARACTERS = 400;
const TOOL_OUTPUT_CHARACTERS = 600;
/** A long run keeps its last steps: they hold what finally worked. */
export const TOOLS_PER_RUN = 24;
/** EverOS names the person in what it writes, and the profile looks for that name. */
const USER = { id: "pac", name: "User" } as const;

const AGENT_NAMES: Record<string, string> = {
  claudeAgent: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  openmausbot: "Bot",
  pacli: "Pacli",
};

export interface IngestRun {
  readonly prompt: string | null;
  readonly reply: string | null;
  readonly provider: string | null;
  readonly requestedAt: string | null;
  readonly tools: ReadonlyArray<{ readonly type: string; readonly payload: string }>;
}

const clip = (text: string, limit: number) =>
  text.length > limit ? text.slice(0, limit) + "…" : text;
const text = (value: unknown) =>
  typeof value === "string" ? value : value == null ? "" : JSON.stringify(value);

function toolStep(type: string, payload: string) {
  const item = parsed(payload);
  if (!item || SKIPPED_TOOL.test(invokedTool(type, item))) return;
  const [name, input, output] =
    type === "command_execution"
      ? ["shell", { command: item.input }, item.output]
      : type === "file_change"
        ? ["edit_file", { file: item.fileName }, item.status]
        : type === "dynamic_tool"
          ? [normalizeToolName(text(item.toolName)) || "tool", item.input, item.output]
          : [type, item.patterns ?? item.input, item.output ?? item.status];
  const raw = text(input);
  const args =
    input && typeof input === "object" && raw.length <= TOOL_INPUT_CHARACTERS
      ? raw
      : JSON.stringify({ input: clip(raw, TOOL_INPUT_CHARACTERS) });

  const result = clip(text(output), TOOL_OUTPUT_CHARACTERS);
  // A search Codex reports without its query or results says nothing.
  if (!raw.trim() && !text(output).trim()) return;
  if ((type === "file_search" || type === "web_search") && !raw.trim()) return;
  // Check what was said in full: clipping must never hide a credential past the cut.
  if (looksSecret(raw) || looksSecret(text(output)) || looksSecret(args) || looksSecret(result))
    return;
  return {
    name:
      text(name)
        .replace(/[^\w.-]/g, "_")
        .slice(0, 64) || "tool",
    args,
    result,
  };
}

/**
 * The messages EverOS reads for a span of finished runs. A turn the person asked not to remember,
 * or one that carries a credential, is left out together with its work.
 */
export function ingestMessages(
  runs: ReadonlyArray<IngestRun>,
  userName: string = USER.name,
): EverOSMessage[] {
  const messages: EverOSMessage[] = [];
  let clock = 0;
  for (const run of runs) {
    const prompt = run.prompt?.trim();
    const reply = run.reply?.trim();
    if (
      !prompt ||
      declinesMemory(prompt) ||
      looksSecret(prompt) ||
      (reply && looksSecret(reply)) ||
      // An acknowledgement says nothing by itself, but "continue" can carry real work.
      (!run.tools.length &&
        /^(?:继续|谢谢|好的?|收到|ok(?:ay)?|thanks?|continue)[。.!！\s]*$/iu.test(prompt)) ||
      asksToForget(prompt) ||
      run.tools.some(({ type, payload }) => unsafeToolPayload(payload, type))
    )
      continue;
    const agent = {
      sender_id: "assistant",
      sender_name: AGENT_NAMES[run.provider ?? ""] ?? "Assistant",
    };
    const started = Date.parse(run.requestedAt ?? "");
    clock = Math.max(clock + 1, Number.isFinite(started) ? started : 0);
    messages.push({
      sender_id: USER.id,
      sender_name: userName || USER.name,
      role: "user",
      timestamp: clock,
      content: clip(prompt, USER_CHARACTERS),
    });
    run.tools.slice(-TOOLS_PER_RUN).forEach((tool, index) => {
      const step = toolStep(tool.type, tool.payload);
      if (!step) return;
      const id = `call_${clock}_${index}`;
      messages.push({
        ...agent,
        role: "assistant",
        timestamp: ++clock,
        content: "",
        tool_calls: [{ id, type: "function", function: { name: step.name, arguments: step.args } }],
      });
      messages.push({
        sender_id: agent.sender_id,
        sender_name: step.name,
        role: "tool",
        timestamp: ++clock,
        content: step.result,
        tool_call_id: id,
      });
    });
    if (reply)
      messages.push({
        ...agent,
        role: "assistant",
        timestamp: ++clock,
        content: clip(reply, REPLY_CHARACTERS),
      });
  }
  return messages;
}
