// Reviewed, non-interactive entry points. A binary name supplied by the daemon
// is never looked up in a shell. Only Claude/Codex use the native MCP transport.
export const providers = [
  ["pacli", "pacli", "Pacli"],
  ["pi", "pi", "Pi"],
  ["opencode", "opencode", "OpenCode"],
  ["cursor-agent", "cursor-agent", "Cursor"],
  ["grok-build", "grok", "Grok Build"],
  ["kiro", "kiro-cli", "Kiro"],
  ["antigravity", "agy", "Antigravity"],
  ["muse", "muse", "Muse Code"],
  ["fx", "fx", "fx"],
  ["gemini", "gemini", "Gemini CLI"],
  ["devin", "devin", "Devin"],
];

const piOptions = [
  "--no-tools",
  "--no-extensions",
  "--no-skills",
  "--no-mcp",
  "--no-context-files",
  "--no-prompt-templates",
  "--no-themes",
  "--no-session",
];

// A model is one argv value. Preserve provider-qualified and nested ids
// (OpenCode, Pi, fx) without accepting flags, paths or shell syntax.
export function validModelId(id, agent) {
  if (typeof id !== "string" || id.length > 200) return false;
  // Claude Code's long-context models include a literal suffix in their CLI id.
  const base = agent === "claude" ? id.replace(/\[1m\]$/, "") : id;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*(?:[/:@][A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(base);
}

export function plainArgs(agent, model) {
  const args = new Map([
    ["pi", ["--print", ...piOptions]],
    ["pacli", ["--print", ...piOptions]],
    ["opencode", ["run", "--format", "default"]],
    ["kiro-cli", ["chat", "--no-interactive", "--trust-tools="]],
    [
      "grok",
      [
        "--permission-mode",
        "dontAsk",
        "--tools",
        "",
        "--no-subagents",
        "--disable-web-search",
        "--prompt-file",
        "prompt.txt",
      ],
    ],
    ["cursor-agent", ["--print", "--mode", "ask", "--output-format", "text"]],
    [
      "agy",
      [
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--mode",
        "plan",
        "--disable-slash-commands",
      ],
    ],
    ["muse", ["exec", "--preset", "empty", "--prompt-file", "prompt.txt"]],
    ["fx", ["ask", "--ask", "--no-save"]],
    [
      "gemini",
      [
        "--prompt",
        "Follow the design brief on stdin.",
        "--approval-mode",
        "plan",
        "--extensions",
        "none",
      ],
    ],
    [
      "devin",
      [
        "--print",
        "--permission-mode",
        "normal",
        "--process-model",
        "in-process",
        "--prompt-file",
        "prompt.txt",
      ],
    ],
  ]).get(agent);
  if (!args) throw Error("Invalid CLI");
  if (model && model !== "default") {
    if (!validModelId(model, agent)) throw Error("Invalid model");
    if (agent === "fx" && /^[a-zA-Z0-9._-]+:/.test(model)) {
      const split = model.indexOf(":");
      args.push("--provider", model.slice(0, split));
      model = model.slice(split + 1);
    }
    args.push("--model", model);
  }
  return args;
}

// OpenTV runs the canvas tool loop itself. The CLI only answers on stdin/stdout.
export function textArgs(agent, model) {
  if (agent !== "claude" && agent !== "codex") return plainArgs(agent, model);
  const selected = [];
  if (model && model !== "default") {
    if (!validModelId(model, agent)) throw Error("Invalid model");
    selected.push("--model", model);
  }
  if (agent === "claude")
    return [
      "-p",
      "--output-format",
      "text",
      "--no-session-persistence",
      "--setting-sources",
      "",
      "--disable-slash-commands",
      "--tools",
      "",
      "--permission-mode",
      "dontAsk",
      "--strict-mcp-config",
      "--mcp-config",
      '{"mcpServers":{}}',
      ...selected,
    ];
  return [
    "exec",
    "--sandbox",
    "read-only",
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    'web_search="disabled"',
    ...[
      "memories",
      "view_image",
      "image_generation",
      "multi_agent",
      "shell_tool",
      "plugins",
      "apps",
    ].flatMap((feature) => ["--disable", feature]),
    ...selected,
    "-",
  ];
}

// A working executable and a usable login are different signals. Only probe
// vendors with a non-interactive status command. Never forward its raw output.
export function statusArgs(agent) {
  switch (agent) {
    case "claude":
      return ["auth", "status", "--json"];
    case "codex":
      return ["login", "status"];
    case "cursor-agent":
      return ["status"];
    case "kiro-cli":
      return ["whoami", "--format", "json"];
    case "fx":
      return ["status", "--json"];
    default:
      return [];
  }
}

export function loginState(agent, code, stdout) {
  if (code === null) return "unknown";
  try {
    if (agent === "claude") {
      const status = JSON.parse(stdout).loggedIn;
      return status === false ? "missing" : status && code === 0 ? "ready" : "unknown";
    }
    if (agent === "codex") return code === 0 ? "ready" : code === 1 ? "missing" : "unknown";
    if (agent === "kiro-cli") {
      const info = JSON.parse(stdout.trimStart().split("\n")[0]);
      return info.account === null ? "missing" : code === 0 ? "ready" : "unknown";
    }
    if (agent === "cursor-agent") {
      if (/not (?:logged in|authenticated)|please (?:log|sign) in/i.test(stdout)) return "missing";
      if (code === 0 && /logged in|authenticated/i.test(stdout)) return "ready";
    }
    if (agent === "fx") {
      const auth = JSON.parse(stdout).auth;
      return auth === "missing" ? "missing" : auth && code === 0 ? "ready" : "unknown";
    }
  } catch {
    // Old or incompatible status format.
  }
  return "unknown";
}

// Antigravity 1.6 takes --print's next argument as a prompt. Its NDJSON
// transport keeps the brief off argv and separates final answers from events.
export function agyAnswer(output) {
  let content = "";
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let packet;
    try {
      packet = JSON.parse(line);
    } catch {
      continue;
    }
    if (packet?.event === "result") {
      const result = packet.result;
      if (!result || result.status === "ERROR" || result.error) return "";
      return (typeof result.response === "string" && result.response.trim()) || content.trim();
    }
    if (
      packet?.type === "message" &&
      packet.role === "assistant" &&
      typeof packet.content === "string"
    )
      content += packet.content;
  }
  return content.trim();
}
