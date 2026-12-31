/**
 * Framework-free core of the PAC runtime: builds the module context, starts and stops modules,
 * matches /pac/* routes and host routes, and dispatches tool calls. `index.ts` wraps this for the server
 * (Effect HTTP + MCP); tests use it directly.
 */
import type { PacModuleFailure } from "@t3tools/pac-contracts";
import { assertRecoveryReviewed } from "./maintenance/dispatch.ts";
import { localizeFailure } from "./locale/routeErrors.ts";
import {
  type PacCaller,
  type PacHostRoute,
  type PacHttpRoute,
  type PacLogger,
  type PacModule,
  type PacProject,
  type PacRequestContext,
  type PacRuntimeContext,
  type PacT3Access,
  type PacThreadEvents,
  type PacTool,
} from "./module.ts";
import { errorResponse, PacHttpError } from "./util.ts";

type Segment = { kind: "static"; value: string } | { kind: "param"; name: string };

export interface CompiledRoute {
  module: string;
  route: PacHttpRoute;
  segments: Segment[];
  wildcard: boolean;
  /** Higher sorts first: more static segments, then no wildcard. */
  score: number;
}

const splitPath = (path: string) => path.split("/").filter((part) => part.length > 0);

export function compileRoute(module: string, route: PacHttpRoute): CompiledRoute {
  // A pattern built with a contract's path helper (`SECRETS.item(":id")`) arrives with its colon
  // percent-encoded; read it as the parameter it is, or the route would never match.
  const parts = splitPath(route.path).map((part) => part.replace(/^%3A/i, ":"));
  const wildcard = parts[parts.length - 1] === "*";
  if (wildcard) parts.pop();
  const segments: Segment[] = parts.map((part) =>
    part.startsWith(":") ? { kind: "param", name: part.slice(1) } : { kind: "static", value: part },
  );
  let score = 0;
  for (const segment of segments) score = score * 4 + (segment.kind === "static" ? 3 : 1);
  score = score * 2 + (wildcard ? 0 : 1);
  // Longer patterns win over shorter ones with the same prefix.
  score += segments.length * 1_000_000;
  return { module, route, segments, wildcard, score };
}

/** Params when `pathname` matches, else null. `pathname` is the raw (encoded) URL path. */
export function matchRoute(
  compiled: CompiledRoute,
  pathname: string,
): Record<string, string> | null {
  const parts = splitPath(pathname);
  if (
    compiled.wildcard
      ? parts.length < compiled.segments.length
      : parts.length !== compiled.segments.length
  ) {
    return null;
  }
  const params: Record<string, string> = {};
  for (let index = 0; index < compiled.segments.length; index++) {
    const segment = compiled.segments[index]!;
    const part = parts[index]!;
    let decoded: string;
    try {
      decoded = decodeURIComponent(part);
    } catch {
      return null;
    }
    if (segment.kind === "static") {
      if (decoded !== segment.value) return null;
    } else {
      params[segment.name] = decoded;
    }
  }
  if (compiled.wildcard) {
    // Keep the rest encoded except for the separators so proxies forward it verbatim.
    const prefixLength = compiled.segments.length;
    const rest = parts.slice(prefixLength).join("/");
    params["*"] = pathname.endsWith("/") && rest.length > 0 ? `${rest}/` : rest;
  }
  return params;
}

export type RouteLookup =
  | { kind: "found"; compiled: CompiledRoute; params: Record<string, string> }
  | { kind: "method-not-allowed"; allowed: string[] }
  | { kind: "not-found" };

export function findRoute(routes: CompiledRoute[], method: string, pathname: string): RouteLookup {
  const wanted = method === "HEAD" ? "GET" : method;
  const allowed = new Set<string>();
  for (const compiled of routes) {
    const params = matchRoute(compiled, pathname);
    if (params === null) continue;
    if (compiled.route.method === "*" || compiled.route.method === wanted) {
      return { kind: "found", compiled, params };
    }
    allowed.add(compiled.route.method);
  }
  return allowed.size > 0
    ? { kind: "method-not-allowed", allowed: [...allowed] }
    : { kind: "not-found" };
}

export interface PacRuntimeOptions {
  modules: PacModule[];
  homeDir: string;
  dataDir: string;
  t3BaseDir: string;
  t3StateDir?: string;
  serverPort: number;
  serverVersion?: string;
  environmentId?: string;
  log: PacLogger;
  projects?: () => Promise<PacProject[]>;
  getProject?: PacRuntimeContext["getProject"];
  t3?: PacT3Access;
  threadEvents?: PacThreadEvents;
}

export interface PacToolkitService {
  /** Calls a tool by name, enforcing policy and writing the call log. */
  call(name: string, args: Record<string, unknown>, caller: PacCaller): Promise<unknown>;
  /** Whether a tool should be listed/callable right now (policy enabled). */
  isEnabled?(name: string, caller?: PacCaller): boolean;
  canCallWithoutApproval?(name: string, caller: PacCaller): Promise<boolean>;
  canList?(tool: PacTool, caller?: PacCaller): boolean;
  /**
   * The tool this call would run that the person is asked about first, looking through pac_call;
   * undefined when the call needs no question or would be refused anyway. The registry
   * verifies approval again at execution even when the caller cannot display a question.
   */
  approvalFor?(
    name: string,
    args: Record<string, unknown>,
    caller: PacCaller,
  ): Promise<{ tool: string; provider?: string; required: boolean } | undefined>;
}

/** Drops every message; for tests. */
export const silentLogger: PacLogger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export class PacRuntime {
  readonly ctx: PacRuntimeContext;
  readonly modules: PacModule[];
  private started: PacModule[] = [];
  private readonly registered = new Map<string, PacModule>();
  private readonly failures = new Map<string, PacModuleFailure>();
  private routes: CompiledRoute[] = [];
  private hostRoutes: { module: string; route: PacHostRoute }[] = [];
  private staticTools: PacTool[] = [];
  private readonly catalogListeners = new Set<(dynamic: PacTool[]) => Promise<void>>();
  observeDynamicTools(listener: (dynamic: PacTool[]) => Promise<void>) {
    this.catalogListeners.add(listener);
    return () => this.catalogListeners.delete(listener);
  }

  constructor(options: PacRuntimeOptions) {
    this.modules = [...options.modules];
    const names = new Set<string>();
    for (const { name } of this.modules) {
      if (!name.trim() || names.has(name))
        throw new Error(`Invalid or duplicate PAC module: ${name}`);
      names.add(name);
    }
    const ctx: PacRuntimeContext = {
      homeDir: options.homeDir,
      dataDir: options.dataDir,
      t3BaseDir: options.t3BaseDir,
      ...(options.t3StateDir ? { t3StateDir: options.t3StateDir } : {}),
      serverPort: options.serverPort,
      ...(options.serverVersion ? { serverVersion: options.serverVersion } : {}),
      ...(options.environmentId ? { environmentId: options.environmentId } : {}),
      log: options.log,
      getService: <T>(name: string) => this.registered.get(name)?.service?.() as T | undefined,
      moduleFailures: () => [...this.failures.values()],
      allTools: () => this.allTools(),
      staticTools: () => this.listStaticTools(),
      startedModules: () => this.started.map((module) => module.name),
      ...(options.getProject ? { getProject: options.getProject } : {}),
      ...(options.projects ? { projects: options.projects } : {}),
      ...(options.t3 ? { t3: options.t3 } : {}),
      ...(options.threadEvents ? { threadEvents: options.threadEvents } : {}),
    };
    this.ctx = ctx;
  }

  async start(): Promise<void> {
    assertRecoveryReviewed(this.ctx);
    if (this.registered.size || this.failures.size) throw new Error("PAC runtime already started");
    for (const module of this.modules) {
      const name = module.name;
      const critical = module.critical ?? false;
      const dependency = module.requires?.find((key) => !this.registered.has(key));
      if (dependency) {
        this.failures.set(name, { name, critical, phase: "dependency", dependency });
        this.ctx.log.error(`PAC module ${name} requires ${dependency}`);
        continue;
      }
      let phase: "start" | "register" = "start";
      try {
        await module.start?.(this.ctx);
        phase = "register";
        // Publish all three surfaces together. A failed tool factory must not leave live routes.
        const routes = (module.routes?.(this.ctx) ?? []).map((route) => compileRoute(name, route));
        const hosts = (module.hostRoutes?.(this.ctx) ?? []).map((route) => ({
          module: name,
          route,
        }));
        const tools = (module.tools?.(this.ctx) ?? []).map((tool) => ({
          ...tool,
          source: tool.source ?? ("builtin" as const),
          provider: tool.provider ?? name,
        }));
        this.routes.push(...routes);
        this.hostRoutes.push(...hosts);
        this.staticTools.push(...tools);
        this.started.push(module);
        this.registered.set(name, module);
      } catch (error) {
        this.failures.set(name, { name, critical, phase });
        this.ctx.log.error(`PAC module ${name} failed to ${phase}`, { error: String(error) });
        await this.stopModule(module);
      }
    }
    this.routes.sort((left, right) => right.score - left.score);
    for (const module of this.started) {
      if (!module.activate) continue;
      try {
        await module.activate(this.ctx);
      } catch (error) {
        // Services already reference each other. Never serve a partially activated graph.
        await this.stop();
        throw new Error(`PAC module ${module.name} failed to activate`, { cause: error });
      }
    }
  }

  private async stopModule(module: PacModule) {
    try {
      await module.stop?.();
    } catch (error) {
      this.ctx.log.warn(`PAC module ${module.name} failed to stop`, { error: String(error) });
    }
  }

  async stop(): Promise<void> {
    for (const module of this.started) {
      if (!module.drain) continue;
      try {
        await module.drain();
      } catch (error) {
        this.ctx.log.warn(`PAC module ${module.name} failed to drain`, { error: String(error) });
      }
    }
    for (const module of [...this.started].reverse()) {
      this.registered.delete(module.name);
      await this.stopModule(module);
    }
    this.started = [];
    this.failures.clear();
    this.routes = [];
    this.hostRoutes = [];
    this.staticTools = [];
  }

  findRoute(method: string, pathname: string): RouteLookup {
    return findRoute(this.routes, method, pathname);
  }

  findHostRoute(hostname: string): { route: PacHostRoute; params: Record<string, string> } | null {
    for (const { route } of this.hostRoutes) {
      const params = route.match(hostname);
      if (params) return { route, params };
    }
    return null;
  }

  /** Runs a matched route; handler exceptions become a 500 PacError. */
  async dispatch(
    handler: (request: Request, ctx: PacRequestContext) => Promise<Response>,
    request: Request,
    ctx: PacRequestContext,
  ): Promise<Response> {
    let response: Response;
    try {
      response = await handler(request, ctx);
    } catch (error) {
      response = errorResponse(error);
      if (response.status >= 500) {
        this.ctx.log.error("PAC route failed", { path: ctx.url.pathname, error: String(error) });
      }
    }
    return response.status >= 400 && ctx.caller?.kind === "user"
      ? localizeFailure(response, request.headers.get("accept-language"), ctx.url.pathname)
      : response;
  }

  /** Routes as compiled (for diagnostics/tests). */
  listRoutes(): CompiledRoute[] {
    return [...this.routes];
  }

  /** Module tools registered at start (core and non-core). */
  listStaticTools(): PacTool[] {
    return [...this.staticTools];
  }

  async allTools(): Promise<PacTool[]> {
    const tools = [...this.staticTools];
    const seen = new Set(tools.map((tool) => tool.name));
    for (const module of this.started) {
      if (!module.dynamicTools) continue;
      try {
        for (const tool of await module.dynamicTools()) {
          if (seen.has(tool.name)) continue;
          seen.add(tool.name);
          tools.push({
            ...tool,
            source: tool.source ?? "builtin",
            provider: tool.provider ?? module.name,
          });
        }
      } catch (error) {
        this.ctx.log.warn(`PAC module ${module.name} failed to list dynamic tools`, {
          error: String(error),
        });
      }
    }
    if (this.catalogListeners.size) {
      const dynamic = tools.slice(this.staticTools.length);
      await Promise.all([...this.catalogListeners].map((listener) => listener(dynamic)));
    }
    return tools;
  }

  toolkit(): PacToolkitService | undefined {
    return this.ctx.getService<PacToolkitService>("toolkit");
  }

  /** Calls a tool through the toolkit (policy + log) or, without one, directly. */
  async callTool(name: string, args: Record<string, unknown>, caller: PacCaller): Promise<unknown> {
    const toolkit = this.toolkit();
    if (toolkit) return toolkit.call(name, args, caller);
    if (this.modules.some((module) => module.name === "toolkit"))
      throw new PacHttpError(503, "toolkit_unavailable", "The tool policy service is unavailable.");
    const tool = (await this.allTools()).find((candidate) => candidate.name === name);
    if (!tool)
      throw new PacHttpError(404, "unknown_tool", PacHttpError.text`Unknown PAC tool ${name}.`);
    return tool.handler(args, caller);
  }
}
