// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- Child processes and timers for stdio MCP servers, outside Effect.
/**
 * 08 · 8.3 命令行形态的 MCP 服务: manages stdio child processes and talks JSON-RPC directly over
 * stdin/stdout without an HTTP loopback hop.
 */
import * as NodeChildProcess from "node:child_process";
import * as NodeEvents from "node:events";
import * as NodeReadline from "node:readline";

import type { PacLogger } from "../module.ts";
import { McpClientError, type McpCallResult, type McpTool } from "./mcpHttpClient.ts";

export interface BridgeSpec {
  name: string;
  command: string;
  args: string[];
  cwd?: string;
  env: Record<string, string>;
  token?: string;
}

interface JsonRpcMessage {
  jsonrpc: "2.0";
  id?: string | number | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const SAFE_ENV_KEYS = [
  "PATH",
  "HOME",
  "LANG",
  "LC_ALL",
  "TMPDIR",
  "USER",
  "SHELL",
  "NODE_EXTRA_CA_CERTS",
];

class StdioMcpProcess {
  readonly spec: BridgeSpec;
  private child: NodeChildProcess.ChildProcess | undefined;
  private discoveryOnly = false;
  private nextId = 1;
  private pending = new Map<
    number,
    {
      resolve: (message: JsonRpcMessage) => void;
      reject: (error: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private initializeResult: { protocolVersion?: unknown; serverInfo?: unknown } | undefined;
  private initializing:
    | Promise<{ protocolVersion?: unknown; serverInfo?: unknown } | undefined>
    | undefined;
  private stderr: string[] = [];
  private readonly log: PacLogger;

  constructor(spec: BridgeSpec, log: PacLogger) {
    this.spec = spec;
    this.log = log;
  }

  get running() {
    return this.child !== undefined && this.child.exitCode === null && !this.child.killed;
  }

  get warmChild() {
    return this.running && this.discoveryOnly && this.initializeResult && !this.pending.size
      ? this.child
      : undefined;
  }

  recentErrors(): string {
    return this.stderr.slice(-20).join("\n");
  }

  private start() {
    const env: Record<string, string> = {};
    for (const key of SAFE_ENV_KEYS) if (process.env[key]) env[key] = process.env[key]!;
    Object.assign(env, this.spec.env);
    const child = NodeChildProcess.spawn(this.spec.command, this.spec.args, {
      cwd: this.spec.cwd || process.env.HOME || undefined,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    this.discoveryOnly = true;
    this.initializeResult = undefined;
    this.initializing = undefined;
    const lines = NodeReadline.createInterface({ input: child.stdout! });
    lines.on("line", (line) => {
      if (this.child === child) this.onLine(line);
    });
    child.stderr!.on("data", (chunk: Buffer) => {
      // A provider may echo its environment on a configuration error, even
      // across chunk boundaries. Never forward that stream for secret inputs.
      if (Object.keys(this.spec.env).length) return;
      this.stderr.push(
        ...chunk
          .toString("utf8")
          .split(/\r?\n/)
          .filter((text) => text.length > 0),
      );
      if (this.stderr.length > 200) this.stderr.splice(0, this.stderr.length - 200);
    });
    const fail = (reason: string) => {
      if (this.child !== child) return;
      this.child = undefined;
      for (const [, waiter] of this.pending) {
        clearTimeout(waiter.timer);
        waiter.reject(new Error(reason));
      }
      this.pending.clear();
    };
    child.on("error", (error) => {
      this.log.warn("PAC stdio MCP process failed to start", {
        server: this.spec.name,
        error: error.message,
      });
      fail(`The command could not start: ${error.message}`);
    });
    child.on("exit", (code, signal) =>
      fail(`The command exited (${signal ?? code}). ${this.recentErrors()}`.trim()),
    );
  }

  private onLine(line: string) {
    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return; // stray log line on stdout
    }
    if (message.method) this.discoveryOnly = false;
    if (message.method && message.id !== undefined && message.id !== null) {
      // A request from the server (roots/list, sampling, elicitation): no client to ask.
      this.write({
        jsonrpc: "2.0",
        id: message.id,
        error: { code: -32601, message: "Not supported through PAC stdio transport." },
      });
      return;
    }
    if (typeof message.id !== "number") return;
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    clearTimeout(waiter.timer);
    waiter.resolve(message);
  }

  private write(message: JsonRpcMessage) {
    this.child?.stdin?.write(`${JSON.stringify(message)}\n`);
  }

  private call(method: string, params: unknown, timeoutMs: number): Promise<JsonRpcMessage> {
    if (!this.running) this.start();
    // Even a completed tool call can leave a browser, a transaction or a background job alive.
    if (method !== "initialize" && method !== "tools/list") this.discoveryOnly = false;
    const id = this.nextId++;
    return new Promise<JsonRpcMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.discoveryOnly = false;
        this.pending.delete(id);
        const error = new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s.`);
        error.name = "TimeoutError";
        reject(error);
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) });
    });
  }

  /** The child's own handshake, once per process. */
  ensureInitialized(
    params?: unknown,
  ): Promise<{ protocolVersion?: unknown; serverInfo?: unknown } | undefined> {
    if (this.running && this.initializeResult !== undefined)
      return Promise.resolve(this.initializeResult);
    if (this.running && this.initializing) return this.initializing;
    const task = this.call(
      "initialize",
      params ?? {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "pac-runtime", version: "1" },
      },
      60_000,
    ).then((reply) => {
      if (reply.error) throw new McpClientError(reply.error.message, reply.error.code);
      this.initializeResult = reply.result as
        | { protocolVersion?: unknown; serverInfo?: unknown }
        | undefined;
      this.write({ jsonrpc: "2.0", method: "notifications/initialized" });
      return this.initializeResult;
    });
    this.initializing = task;
    task.catch(() => {
      if (this.initializing === task) this.initializing = undefined;
    });
    return task;
  }

  async request(method: string, params: unknown, timeoutMs: number): Promise<unknown> {
    await this.ensureInitialized(undefined);
    const reply = await this.call(method, params, timeoutMs);
    if (reply.error) throw new McpClientError(reply.error.message, reply.error.code);
    return reply.result;
  }

  stop() {
    const child = this.child;
    this.child = undefined;
    for (const [, waiter] of this.pending) {
      clearTimeout(waiter.timer);
      waiter.reject(new Error("The stdio MCP process stopped."));
    }
    this.pending.clear();
    if (child && child.exitCode === null) {
      child.kill("SIGTERM");
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }, 3_000).unref();
    }
  }
}

export interface StdioBridgesOptions {
  /** Looks up the launch spec (env values come from ConnectorSecrets). */
  resolve(name: string): Promise<BridgeSpec | undefined>;
  log: PacLogger;
}

export class StdioBridges {
  private readonly processes = new Map<string, StdioMcpProcess>();
  private readonly users = new Map<string, number>();
  private readonly sleeping = new Set<string>();
  private readonly options: StdioBridgesOptions;

  constructor(options: StdioBridgesOptions) {
    this.options = options;
  }

  private async processFor(name: string): Promise<StdioMcpProcess> {
    const spec = await this.options.resolve(name);
    if (!spec) throw new McpClientError(`Unknown stdio MCP server ${name}.`);
    this.sleeping.delete(name);
    const existing = this.processes.get(name);
    if (
      existing &&
      existing.spec.command === spec.command &&
      JSON.stringify(existing.spec.args) === JSON.stringify(spec.args) &&
      existing.spec.cwd === spec.cwd
    )
      return existing;
    existing?.stop();
    const created = new StdioMcpProcess(spec, this.options.log);
    this.processes.set(name, created);
    return created;
  }

  /** In-process MCP client talking directly to the stdio child process. */
  client(name: string, callTimeoutMs = 120_000) {
    // Keep the child through credential resolution, initialization and every discovery page.
    const use = async <T>(work: (proc: StdioMcpProcess) => Promise<T>) => {
      this.users.set(name, (this.users.get(name) ?? 0) + 1);
      try {
        return await work(await this.processFor(name));
      } finally {
        const remaining = this.users.get(name)! - 1;
        if (remaining) this.users.set(name, remaining);
        else this.users.delete(name);
      }
    };
    const initialize = async (proc: StdioMcpProcess): Promise<void> => {
      const result = await proc.ensureInitialized(undefined);
      if (typeof result?.protocolVersion === "string")
        client.protocolVersion = result.protocolVersion;
      if (result?.serverInfo && typeof result.serverInfo === "object")
        client.serverInfo = result.serverInfo as { name?: string; version?: string };
    };
    const client = {
      serverInfo: undefined as { name?: string; version?: string } | undefined,
      protocolVersion: undefined as string | undefined,
      initialize: () => use(initialize),
      listTools: () =>
        use(async (proc): Promise<McpTool[]> => {
          await initialize(proc);
          const tools: McpTool[] = [];
          let cursor: string | undefined;
          for (let page = 0; page < 20; page++) {
            const result = (await proc.request("tools/list", cursor ? { cursor } : {}, 60_000)) as {
              tools?: McpTool[];
              nextCursor?: string;
            };
            tools.push(...(result?.tools ?? []));
            cursor = result?.nextCursor;
            if (!cursor) break;
          }
          return tools;
        }),
      callTool: (toolName: string, args: Record<string, unknown>) =>
        use(
          async (proc) =>
            (await proc.request(
              "tools/call",
              { name: toolName, arguments: args },
              callTimeoutMs,
            )) as McpCallResult,
        ),
      async close(): Promise<void> {
        // Keep the child process warm across tool calls until stop(name) / stopAll().
      },
    };
    return client;
  }

  isSleeping(name: string): boolean {
    return this.sleeping.has(name);
  }

  async releaseIdle(canRelease: () => Promise<boolean>) {
    const warm = (name: string) =>
      this.users.has(name) ? undefined : this.processes.get(name)?.warmChild;
    const candidates = [...this.processes]
      .filter(([, proc]) => proc.running)
      .map(([name]) => ({ name, child: warm(name) }));
    const result = { released: 0, skipped: candidates.length, failed: 0 };
    if (!candidates.some(({ child }) => child) || !(await canRelease())) return result;
    const exits: Promise<boolean>[] = [];
    for (const { name, child } of candidates) {
      if (!child || warm(name) !== child) continue;
      exits.push(
        NodeEvents.EventEmitter.once(child, "exit", { signal: AbortSignal.timeout(5_000) }).then(
          () => true,
          () => false,
        ),
      );
      this.stop(name);
      this.sleeping.add(name);
      result.skipped--;
    }
    for (const exited of await Promise.all(exits)) {
      if (exited) result.released++;
      else result.failed++;
    }
    return result;
  }

  stop(name: string) {
    this.sleeping.delete(name);
    this.processes.get(name)?.stop();
    this.processes.delete(name);
  }

  stopAll() {
    this.sleeping.clear();
    for (const name of this.processes.keys()) this.stop(name);
  }

  running(name: string): boolean {
    return this.processes.get(name)?.running ?? false;
  }
}
