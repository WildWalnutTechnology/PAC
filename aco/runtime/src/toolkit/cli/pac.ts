#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Standalone CLI without workspace dependencies or Effect.
/**
 * `pac` — the PAC command line on the cloud computer (ARCHITECTURE 02 · 2.10, 2.15). pac run [--on
 * DEVICE] [--need gpu,...] [--no-sync] [--no-pull] [--timeout SEC] [--thread ID] -- COMMAND
 * [ARGS...] pac devices [--json] Talks to the runtime on 127.0.0.1 with the token in
 * ~/.config/pac/cli.json (written by the runtime at start, mode 600).
 */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import type { PacDoctorCheck, PacDoctorReport, PacEventHistory } from "@t3tools/pac-contracts";
import { REMOTE_USAGE, remoteCommand } from "./remote.ts";

interface CliConfig {
  url: string;
  token: string;
}

const USAGE = `用法：
  pac run [--on 设备] [--need gpu,...] [--no-sync] [--no-pull] [--timeout 秒] [--thread 会话ID] -- 命令 [参数...]
      在协同设备上跑一条命令：同步当前项目目录 → 实时输出 → 产物回到项目目录
  pac skills doctor | sync | create <SKILL.md> | review <来源> <名称> <目录> | publish <来源> <名称> <目录> <版本>
      检查或修复共享技能入口，创建通用技能，或将审核过的 Agent 技能目录移入 AIOS（原位置保留链接）。
  pac doctor [--desktop] [--json]
      检查 ACO 服务、存储、Docker 和桌面组件。--desktop 另用临时桌面实测浏览器、输入、画面和资源限制。
  pac events [--json]
      查看本机最近的升级、连接、资源和应用事件（UTC）
  pac feedback
      预览脱敏报告。发送前需在 PAC 中确认。
  pac devices [--json]
      列出协同设备和它们借出的能力
  pac build -- 命令 [参数...]
      在当前电脑按 CPU 和内存排队构建。用 pac build --status 查看当前预算。
  pac build --share 输入版本 -- 命令 [参数...]
      仅合并同时进行、目录和环境相同的构建。输入版本必须覆盖所有源码、依赖和配置。
  pac launch <程序> [参数...]
      在当前任务的 Agent 电脑中启动程序，例如 pac launch browser https://example.com
${REMOTE_USAGE}
  pac space <ls|new|open|release> [参数...]
      管理多桌面空间：列出空间、新建空间、在空间打开应用、释放空间控制权
  pac app <ls|open|tools> [参数...]
      查看或打开 PAC 电脑上的应用（如 pac.paper、pac.board、pac.docs）
  pac mcp
      以 stdio MCP 服务形式桥接到本机 PAC /mcp（可配给外部 Claude Code / Codex CLI）
`;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): CliConfig {
  const file =
    env.PAC_CLI_CONFIG_FILE ?? NodePath.join(NodeOS.homedir(), ".config", "pac", "cli.json");
  let parsed: Partial<CliConfig>;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(file, "utf8")) as Partial<CliConfig>;
  } catch {
    throw new Error(`找不到 ${file}：运行时没在这台电脑上运行，或者你不是运行时的用户`);
  }
  if (!parsed.url || !parsed.token) throw new Error(`${file} 不完整`);
  return { url: parsed.url, token: parsed.token };
}

export interface RunArgs {
  device?: string;
  need: string[];
  sync: boolean;
  pull: boolean;
  timeoutSec?: number;
  threadId?: string;
  command: string[];
}

export function parseRunArgs(argv: string[]): RunArgs {
  const out: RunArgs = { need: [], sync: true, pull: true, command: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const value = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} 后面要跟一个值`);
      return v;
    };
    if (a === "--") {
      out.command = argv.slice(i + 1);
      break;
    }
    if (a === "--on") out.device = value();
    else if (a.startsWith("--on=")) out.device = a.slice(5);
    else if (a === "--need") out.need.push(...value().split(","));
    else if (a.startsWith("--need=")) out.need.push(...a.slice(7).split(","));
    else if (a === "--no-sync") out.sync = false;
    else if (a === "--no-pull") out.pull = false;
    else if (a === "--timeout") out.timeoutSec = Number(value());
    else if (a === "--thread") out.threadId = value();
    else if (a.startsWith("-")) throw new Error(`不认识的参数 ${a}`);
    else {
      out.command = argv.slice(i);
      break;
    }
  }
  out.need = out.need.map((n) => n.trim()).filter(Boolean);
  if (out.command.length === 0) throw new Error("缺少要执行的命令（写在 -- 后面）");
  return out;
}

async function cmdRun(config: CliConfig, argv: string[]): Promise<number> {
  const args = parseRunArgs(argv);
  const threadId = args.threadId ?? process.env.PAC_THREAD_ID ?? process.env.T3_THREAD_ID;
  const body = {
    ...(args.device ? { device: args.device } : {}),
    need: args.need,
    projectDir: process.cwd(),
    // One argument: a shell line (pipes, &&). Several: an argv the device checks name by name.
    command: args.command.length === 1 ? args.command[0] : args.command,
    sync: args.sync,
    pull: args.pull,
    ...(args.timeoutSec ? { timeoutSec: args.timeoutSec } : {}),
    ...(threadId ? { threadId } : {}),
  };
  const response = await fetch(`${config.url}/pac/cli/run`, {
    method: "POST",
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok || !response.body) {
    process.stderr.write(`pac: ${response.status} ${await response.text()}\n`);
    return 1;
  }
  let exit = 1;
  let buffered = "";
  const decoder = new TextDecoder();
  const handle = (line: string) => {
    if (!line.trim()) return;
    const event = JSON.parse(line) as { type: string; [k: string]: unknown };
    switch (event.type) {
      case "device":
        process.stderr.write(`pac: 在「${String(event.name)}」上运行\n`);
        return;
      case "sync":
        process.stderr.write(
          `pac: 已同步 ${String(event.files)} 个文件（${formatBytes(Number(event.bytes))}）\n`,
        );
        return;
      case "output":
        (event.fd === 2 ? process.stderr : process.stdout).write(String(event.data));
        return;
      case "artifacts": {
        const files = event.files as string[];
        if (files.length > 0)
          process.stderr.write(
            `pac: ${files.length} 个产物回到项目目录：${files.slice(0, 10).join("、")}${files.length > 10 ? " …" : ""}\n`,
          );
        return;
      }
      case "exit":
        exit = Number(event.code);
        return;
      case "error":
        process.stderr.write(`pac: ${String(event.message)}\n`);
        return;
    }
  };
  for await (const part of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffered += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buffered.indexOf("\n")) >= 0) {
      handle(buffered.slice(0, nl));
      buffered = buffered.slice(nl + 1);
    }
  }
  handle(buffered);
  return exit;
}

export function formatDoctor(report: PacDoctorReport) {
  const labels = {
    runtime: "ACO 服务",
    storage: "数据目录读写",
    docker: "Docker 引擎",
    components: "桌面组件",
    desktop: "浏览器、画面和输入",
    isolation: "桌面资源限制",
  } satisfies Record<PacDoctorCheck["id"], string>;
  const state = { pass: "通过", warn: "注意", fail: "失败", skipped: "跳过" };
  const reason = {
    missing: "缺少组件，请检查安装",
    unsupported: "当前环境不支持这项检查",
    not_requested: "使用 --desktop 实测",
    busy: "桌面名额已满，请稍后重试",
    unreachable: "已安装 Docker 命令，请检查引擎状态和访问权限",
    unavailable: "服务或资源控制不可用",
    failed: "实测未通过",
  } satisfies Record<NonNullable<PacDoctorCheck["reason"]>, string>;
  return [
    `ACO 诊断 · ${state[report.status]} · ${report.durationMs} ms`,
    ...report.checks.map((item) =>
      [
        `[${state[item.status]}]`,
        labels[item.id],
        item.reason && reason[item.reason],
        item.memoryMiB && `${item.memoryMiB} MiB，禁用交换，最多 ${item.tasks} 个任务`,
      ]
        .filter(Boolean)
        .join(" "),
    ),
  ].join("\n");
}

async function cmdDoctor(config: CliConfig, argv: string[]): Promise<number> {
  if (argv.some((arg) => arg !== "--desktop" && arg !== "--json"))
    throw new Error("用法：pac doctor [--desktop] [--json]");
  const response = await fetch(`${config.url}/pac/cli/doctor`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(65_000),
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify({ desktop: argv.includes("--desktop") }),
  });
  if (!response.ok) throw new Error(`无法运行 ACO 诊断（HTTP ${response.status}）`);
  const report = (await response.json()) as PacDoctorReport;
  process.stdout.write(
    (argv.includes("--json") ? JSON.stringify(report, null, 2) : formatDoctor(report)) + "\n",
  );
  return report.status === "pass" ? 0 : 1;
}

async function cmdDevices(config: CliConfig, argv: string[]): Promise<number> {
  const response = await fetch(`${config.url}/pac/cli/devices`, {
    headers: { authorization: `Bearer ${config.token}` },
  });
  if (!response.ok) {
    process.stderr.write(`pac: ${response.status} ${await response.text()}\n`);
    return 1;
  }
  const { devices } = (await response.json()) as {
    devices: { name: string; status: string; os: string; caps: string[]; roleNote?: string }[];
  };
  if (argv.includes("--json")) {
    process.stdout.write(`${JSON.stringify(devices, null, 2)}\n`);
    return 0;
  }
  const label: Record<string, string> = {
    available: "在线",
    busy: "忙",
    paused: "暂停借出",
    offline: "离线",
  };
  for (const d of devices) {
    process.stdout.write(
      `${d.name}\t${label[d.status] ?? d.status}\t${d.os}\t${d.caps.join(" ")}\n`,
    );
    if (d.roleNote) process.stdout.write(`\t分工：${d.roleNote}\n`);
  }
  if (devices.length === 0)
    process.stdout.write("还没有协同设备。在 App 的「设置 · 设备协同」里添加。\n");
  return 0;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

async function cmdSpace(config: CliConfig, argv: string[]): Promise<number> {
  const [sub = "ls", ...rest] = argv;
  const headers = { authorization: `Bearer ${config.token}`, "content-type": "application/json" };
  if (sub === "ls" || sub === "list") {
    const response = await fetch(`${config.url}/pac/desktop/spaces`, { headers });
    if (!response.ok) {
      process.stderr.write(`pac space: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    const data = (await response.json()) as {
      activeSpaceId: string;
      spaces: {
        spaceId: string;
        number: number;
        title: string;
        pinned: boolean;
        agent?: { status: string; taskTitle: string; agentLabel: string };
      }[];
    };
    if (rest.includes("--json")) {
      process.stdout.write(`${JSON.stringify(data, null, 2)}\n`);
      return 0;
    }
    for (const s of data.spaces) {
      const active = s.spaceId === data.activeSpaceId ? "*" : " ";
      const status = s.agent ? `[${s.agent.status}:${s.agent.agentLabel}]` : "";
      process.stdout.write(`${active} ${s.spaceId}\t${s.title}\t${status}\n`);
    }
    return 0;
  }
  if (sub === "new" || sub === "create") {
    const title = rest.find((a) => !a.startsWith("-"));
    const response = await fetch(`${config.url}/pac/desktop/spaces`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        ...(title ? { title } : {}),
        activate: !rest.includes("--background"),
      }),
    });
    if (!response.ok) {
      process.stderr.write(`pac space new: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    process.stdout.write(`${await response.text()}\n`);
    return 0;
  }
  if (sub === "open") {
    const appId = rest[0];
    if (!appId) {
      process.stderr.write("用法：pac space open <appId> [target] [--space <spaceId>]\n");
      return 2;
    }
    const spaceIdx = rest.indexOf("--space");
    const spaceId = spaceIdx >= 0 ? rest[spaceIdx + 1] : undefined;
    const target = rest[1] && !rest[1].startsWith("-") ? rest[1] : undefined;
    const response = await fetch(`${config.url}/pac/desktop/windows`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        appId,
        ...(target ? { target } : {}),
        ...(spaceId ? { spaceId } : {}),
      }),
    });
    if (!response.ok) {
      process.stderr.write(`pac space open: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    process.stdout.write(`${await response.text()}\n`);
    return 0;
  }
  if (sub === "release" || sub === "stop") {
    const spaceId = rest[0];
    if (!spaceId) {
      process.stderr.write("用法：pac space release <spaceId>\n");
      return 2;
    }
    const response = await fetch(
      `${config.url}/pac/desktop/spaces/${encodeURIComponent(spaceId)}/stop`,
      { method: "POST", headers, body: "{}" },
    );
    if (!response.ok) {
      process.stderr.write(`pac space release: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    process.stdout.write(`${await response.text()}\n`);
    return 0;
  }
  process.stderr.write(`pac space: 不认识的子命令 ${sub}\n`);
  return 2;
}

async function cmdApp(config: CliConfig, argv: string[]): Promise<number> {
  const [sub = "ls", ...rest] = argv;
  const headers = { authorization: `Bearer ${config.token}`, "content-type": "application/json" };
  if (sub === "ls" || sub === "list") {
    const response = await fetch(`${config.url}/pac/apps`, { headers });
    if (!response.ok) {
      process.stderr.write(`pac app: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    const { apps } = (await response.json()) as {
      apps: { id: string; title: string; state: string; manifest?: { mcp?: unknown } }[];
    };
    if (rest.includes("--json")) {
      process.stdout.write(`${JSON.stringify(apps, null, 2)}\n`);
      return 0;
    }
    for (const app of apps) {
      process.stdout.write(
        `${app.id}\t${app.title}\t${app.state}\t${app.manifest?.mcp ? "mcp" : ""}\n`,
      );
    }
    return 0;
  }
  if (sub === "open") {
    return cmdSpace(config, ["open", ...rest]);
  }
  if (sub === "tools") {
    const appId = rest[0];
    if (!appId) {
      process.stderr.write("用法：pac app tools <appId> [--refresh]\n");
      return 2;
    }
    const refresh = rest.includes("--refresh") ? "?refresh=1" : "";
    const response = await fetch(
      `${config.url}/pac/apps/${encodeURIComponent(appId)}/tools${refresh}`,
      { headers },
    );
    if (!response.ok) {
      process.stderr.write(`pac app tools: ${response.status} ${await response.text()}\n`);
      return 1;
    }
    process.stdout.write(`${await response.text()}\n`);
    return 0;
  }
  process.stderr.write(`pac app: 不认识的子命令 ${sub}\n`);
  return 2;
}

async function cmdEvents(config: CliConfig, args: string[], preview: boolean) {
  if (args.length && (preview || args.length !== 1 || args[0] !== "--json"))
    throw new Error(preview ? "pac feedback" : "pac events [--json]");
  if (process.env.T3CODE_THREAD_ID || process.env.PAC_DESKTOP_TOKEN)
    throw new Error("在任务中请使用 pac_system_events 并请求授权。");
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(config.url) || !/^[a-f0-9]{64}$/.test(config.token))
    throw new Error("请使用本机 ACO 生成的 CLI 配置。");
  const res = await fetch(`${config.url}/pac/cli/events`, {
    headers: { authorization: `Bearer ${config.token}` },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) throw new Error(`无法读取系统事件（HTTP ${res.status}）。`);
  const { events, incomplete, report } = (await res.json()) as PacEventHistory & { report: string };
  if (preview) process.stdout.write(`${report}\n仅在本机预览。请在 PAC 的系统诊断中确认后发送。\n`);
  else if (args.length) process.stdout.write(`${JSON.stringify({ events, incomplete })}\n`);
  else {
    if (incomplete) process.stderr.write("部分历史记录不可用。\n");
    for (const event of events)
      process.stdout.write(
        (event.kind === "update"
          ? [event.at, "ACO", event.target, event.phase, event.error]
          : [event.at, event.kind]
        )
          .filter(Boolean)
          .join(" ") + "\n",
      );
  }
  return 0;
}

/** No --thread override, redirect, host display or fallback to the real browser. */
async function cmdLaunch(config: CliConfig, [program, ...args]: string[]) {
  const threadId = process.env.T3CODE_THREAD_ID;
  const session = process.env.PAC_DESKTOP_TOKEN;
  if (!program || !threadId || !session)
    throw new Error("请在 ACO 任务中使用 pac launch <程序> [参数...]。");
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(config.url) || !/^[a-f0-9]{64}$/.test(config.token))
    throw new Error("请使用本机 ACO 生成的 CLI 配置。");
  const response = await fetch(`${config.url}/pac/cli/launch`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    headers: {
      authorization: `Bearer ${config.token}`,
      "x-pac-desktop-session": session,
      "content-type": "application/json",
    },
    body: JSON.stringify({ threadId, program, args, cwd: process.cwd() }),
  });
  const result = (await response.json().catch(() => undefined)) as
    | { ok?: boolean; error?: string; message?: string; details?: { recoveryTool?: string } }
    | undefined;
  if (!response.ok || result?.ok !== true) {
    if (result?.error === "approval_required" && result.details?.recoveryTool === "preview_open")
      throw new Error(
        '需要用户批准。请用原网址调用 preview_open，指定 browser="dev" 和 open=true，在当前对话右侧打开。',
      );
    if (result?.error === "approval_required")
      throw new Error("需要用户批准，请通过 pac_computer_launch 请求授权。");
    throw new Error(result?.message ?? `无法启动程序（HTTP ${response.status}）。`);
  }
  process.stdout.write(`${JSON.stringify(result)}\n`);
  return 0;
}

/** Stdio JSON-RPC bridge to PAC's Streamable HTTP /mcp endpoint for external CLI agents. */
async function cmdMcp(config: CliConfig): Promise<number> {
  const token = process.env.PAC_MCP_TOKEN?.trim() || config.token;
  const endpoint = `${config.url}/mcp`;
  let sessionId: string | undefined;
  let buffer = "";
  process.stdin.setEncoding("utf8");
  for await (const chunk of process.stdin as AsyncIterable<string>) {
    buffer += chunk;
    let idx: number;
    while ((idx = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line) continue;
      try {
        const res = await fetch(endpoint, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-protocol-version": "2025-06-18",
            ...(sessionId ? { "mcp-session-id": sessionId } : {}),
          },
          body: line,
        });
        const sid = res.headers.get("mcp-session-id");
        if (sid) sessionId = sid;
        if (res.status === 202 || res.status === 204) continue;
        const ct = res.headers.get("content-type") ?? "";
        const text = await res.text();
        if (ct.includes("text/event-stream")) {
          for (const block of text.split(/\r?\n\r?\n/)) {
            const data = block
              .split(/\r?\n/)
              .filter((l) => l.startsWith("data:"))
              .map((l) => l.slice(5).trimStart())
              .join("\n");
            if (data) process.stdout.write(`${data}\n`);
          }
        } else if (text.trim()) {
          process.stdout.write(`${text.trim()}\n`);
        }
      } catch (err) {
        process.stderr.write(`pac mcp: ${(err as Error).message}\n`);
      }
    }
  }
  return 0;
}

export function skillCommand(argv: string[]) {
  const [action, first, second] = argv;
  if ((action === "doctor" || action === "sync") && argv.length === 1) return { action };
  if (action === "create" && first && argv.length === 2)
    return {
      action,
      content: NodeFS.readFileSync(first, "utf8"),
      ...(NodePath.basename(first) === "SKILL.md"
        ? { file: NodePath.dirname(NodePath.resolve(first)) }
        : {}),
    };
  const [, , , file, revision] = argv;
  if (
    first &&
    second &&
    file &&
    ((action === "review" && argv.length === 4) ||
      (action === "publish" && revision && argv.length === 5))
  )
    return { action, source: first, name: second, file, ...(revision ? { revision } : {}) };
  throw new Error(
    "pac skills doctor | sync | create <SKILL.md> | review <source> <name> <folder> | publish <source> <name> <folder> <revision>",
  );
}

// 0 complete, 1 HTTP failure, 2 invocation/transport error, 3 partial distribution.
export function skillExitCode(report: Record<string, unknown>) {
  return ["conflicts", "missing", "unavailable"].some(
    (k) => Array.isArray(report[k]) && report[k].length > 0,
  )
    ? 3
    : 0;
}

async function cmdSkills(config: CliConfig, args: string[]) {
  const response = await fetch(`${config.url}/pac/cli/skills`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
    headers: { authorization: `Bearer ${config.token}`, "content-type": "application/json" },
    body: JSON.stringify(skillCommand(args)),
  });
  const text = await response.text();
  process.stdout.write(text + "\n");
  return response.ok ? skillExitCode(JSON.parse(text)) : 1;
}

export async function main(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(USAGE);
    return command ? 0 : 2;
  }
  try {
    if (command === "remote") {
      process.stdout.write(`${await remoteCommand(rest, loadConfig)}\n`);
      return 0;
    }
    const config = loadConfig();
    if (command === "events" || command === "feedback")
      return await cmdEvents(config, rest, command === "feedback");
    if (command === "launch") return await cmdLaunch(config, rest);
    if (command === "run") return await cmdRun(config, rest);
    if (command === "doctor") return await cmdDoctor(config, rest);
    if (command === "devices") return await cmdDevices(config, rest);
    if (command === "space" || command === "spaces") return await cmdSpace(config, rest);
    if (command === "app" || command === "apps") return await cmdApp(config, rest);
    if (command === "skills") return await cmdSkills(config, rest);
    if (command === "mcp") return await cmdMcp(config);
    process.stderr.write(`pac: 不认识的命令 ${command}\n\n${USAGE}`);
    return 2;
  } catch (error) {
    process.stderr.write(`pac: ${(error as Error).message}\n`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
