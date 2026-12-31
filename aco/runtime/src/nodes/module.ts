// oxlint-disable effecttsgo/node-builtin-import -- plain TypeScript PAC module outside the Effect runtime.
/**
 * nodes: device channel server + capability directory (ARCHITECTURE 02).
 * See README.md in this folder.
 */
import { readService } from "../servicePorts.ts";
import { localCliAuthorized, setLocalCliToken } from "../cliToken.ts";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  NODE_CHANNEL_PORT,
  NODES,
  type DeviceCallResult,
  type DeviceGrantsOp,
  type DeviceRegister,
  type DeviceRunEvent,
  type DeviceRunRequest,
  type FileSource,
} from "@t3tools/pac-contracts";

import {
  json,
  pacError,
  type PacCaller,
  type PacHttpRoute,
  type PacModule,
  type PacRuntimeContext,
  type PacTool,
} from "../module.ts";
import { clipOutput, readBoundedJson, isRecord, PacHttpError, errorResponse } from "../util.ts";
import { NodeError, NodeService, type InvokeOptions } from "./channel.ts";
import { runOnDevice, writeCliConfig } from "./runner.ts";

export { NodeService, NodeError, offeredCaps, leaseResource } from "./channel.ts";
export { selectDevices, capsForNeed } from "./catalog.ts";

/** Public service: ctx.getService<NodesService>("nodes"). */
export interface NodesService {
  readonly node: NodeService;
  invoke(
    device: string,
    cap: string,
    args: Record<string, unknown>,
    options?: InvokeOptions,
  ): Promise<DeviceCallResult>;
}

interface FilesServiceLike {
  recordSource?: (path: string, source: FileSource) => unknown;
}

export interface NodesModuleOptions {
  /** gRPC port. Default env PAC_NODE_CHANNEL_PORT, else 3774. 0 = random (tests). */
  port?: number;
  heartbeatSec?: number;
  leaseTtlSec?: number;
  /** Write ~/.config/pac/cli.json for the `pac` CLI (default true). */
  writeCliConfig?: boolean;
}

const str = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

export function createNodesModule(moduleOptions: NodesModuleOptions = {}): PacModule {
  let node: NodeService | undefined;
  /** Thread titles from the server's event stream, for 「谁在用」 on the device card. */
  const threadTitles = new Map<string, string>();
  let unsubscribeThreads: (() => void) | undefined;
  /** Token for the local `pac` CLI (~/.config/pac/cli.json). */
  let cliToken = "";

  const ensure = (ctx: PacRuntimeContext): NodeService => {
    if (!node) {
      const envPort = Number(process.env.PAC_NODE_CHANNEL_PORT);
      node = new NodeService({
        dataDir: ctx.dataDir,
        homeDir: ctx.homeDir,
        log: ctx.log,
        port:
          moduleOptions.port ??
          (Number.isInteger(envPort) && envPort >= 0 ? envPort : NODE_CHANNEL_PORT),
        ...(moduleOptions.heartbeatSec ? { heartbeatSec: moduleOptions.heartbeatSec } : {}),
        ...(moduleOptions.leaseTtlSec ? { leaseTtlSec: moduleOptions.leaseTtlSec } : {}),
        recordSource: (path, source) =>
          ctx.getService<FilesServiceLike>("files")?.recordSource?.(path, source),
        threadTitle: async (threadId) => threadTitles.get(threadId),
      });
    }
    return node;
  };

  /** pac run: NDJSON stream of DeviceRunEvent; the last line is always exit or error. */
  const runResponse = (
    ctx: PacRuntimeContext,
    body: DeviceRunRequest,
    botId?: string,
  ): Response => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const emit = (event: DeviceRunEvent) => {
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          } catch {
            // client went away; the run continues and its artifacts still land
          }
        };
        void runOnDevice(
          {
            node: ensure(ctx),
            homeDir: ctx.homeDir,
            dataDir: ctx.dataDir,
            ...(botId ? { botId } : {}),
          },
          body,
          emit,
        ).finally(() => {
          try {
            controller.close();
          } catch {
            // already closed
          }
        });
      },
    });
    return new Response(stream, {
      headers: {
        "content-type": "application/x-ndjson; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  };

  const cliAuthorized = localCliAuthorized;

  /** Resolve explicit save paths under the ACO home directory. */
  const saveDirFor = (
    ctx: PacRuntimeContext,
    args: Record<string, unknown>,
  ): string | undefined => {
    const saveTo = str(args.saveTo);
    if (saveTo) {
      const resolved = NodePath.resolve(ctx.homeDir, saveTo);
      const rel = NodePath.relative(ctx.homeDir, resolved);
      if (rel.startsWith("..") || NodePath.isAbsolute(rel))
        throw new Error("saveTo must be inside the home directory");
      return resolved;
    }
    return undefined;
  };

  const callFromTool = async (
    ctx: PacRuntimeContext,
    caller: PacCaller,
    args: Record<string, unknown>,
    cap: string,
    capArgs: Record<string, unknown>,
    extra: InvokeOptions = {},
  ): Promise<DeviceCallResult> => {
    const device = str(args.device);
    if (!device) throw new Error("`device` (name or id) is required");
    const timeoutSec =
      typeof args.timeoutSec === "number" && args.timeoutSec > 0 ? args.timeoutSec : undefined;
    const saveDir = saveDirFor(ctx, args);
    if (args.operationId !== undefined && typeof args.operationId !== "string")
      throw new NodeError("invalid", "invalid operationId");
    return ensure(ctx).invoke(device, cap, capArgs, {
      ...(typeof args.operationId === "string" ? { operationId: args.operationId } : {}),
      ...(timeoutSec ? { timeoutMs: timeoutSec * 1000 } : {}),
      ...(caller.threadId ? { threadId: caller.threadId } : {}),
      ...(caller.botId ? { botId: caller.botId } : {}),
      initiator: caller.kind === "user" ? "user" : caller.botId ? "bot" : "agent",
      ...(saveDir ? { saveDir } : {}),
      ...extra,
    });
  };

  /** A device keeps up to 1 MiB of each stream; a model gets the two ends. */
  const clipExec = (call: DeviceCallResult): DeviceCallResult => {
    if (!isRecord(call.result)) return call;
    const { stdout, stderr } = call.result;
    return {
      ...call,
      result: {
        ...call.result,
        ...(typeof stdout === "string" ? { stdout: clipOutput(stdout).text } : {}),
        ...(typeof stderr === "string" ? { stderr: clipOutput(stderr).text } : {}),
      },
    };
  };

  const operationProp = {
    type: "string",
    description: "同一操作重试时沿用此 ID。重复请求只返回回执，不重复执行。",
  };
  const deviceProp = { type: "string", description: "协同设备的名称或 ID（见 pac_device_list）" };
  const timeoutProp = {
    type: "number",
    description: "最长等待秒数，默认 60。设备离线时会一直等到这个时间",
  };
  const saveToProp = {
    type: "string",
    description: "产物存放目录（相对家目录）。默认当前项目，或 ~/Documents/PAC/设备/<设备名>/",
  };

  return {
    name: "nodes",

    async start(ctx) {
      await ensure(ctx).start();
      unsubscribeThreads = ctx.threadEvents?.subscribe((event) => {
        if (event.type !== "thread") return;
        if (event.deleted) threadTitles.delete(event.threadId);
        else threadTitles.set(event.threadId, event.title);
      });
      cliToken = NodeCrypto.randomBytes(32).toString("hex");
      setLocalCliToken(cliToken);
      if (moduleOptions.writeCliConfig !== false && process.env.PAC_CLI_CONFIG !== "0") {
        try {
          writeCliConfig(ctx.homeDir, `http://127.0.0.1:${ctx.serverPort}`, cliToken);
        } catch (error) {
          ctx.log.warn("pac.nodes: could not write the pac CLI config", { error: String(error) });
        }
      }
    },

    async stop() {
      cliToken = "";
      setLocalCliToken("");
      unsubscribeThreads?.();
      unsubscribeThreads = undefined;
      threadTitles.clear();
      await node?.stop();
      node = undefined;
    },

    service(): NodesService {
      return {
        get node() {
          if (!node) throw new Error("nodes module not started");
          return node;
        },
        invoke: (device, cap, args, options) => {
          if (!node) throw new Error("nodes module not started");
          return node.invoke(device, cap, args, options);
        },
      };
    },

    routes(ctx): PacHttpRoute[] {
      const handleError = (error: unknown) => {
        if (error instanceof PacHttpError) return errorResponse(error);
        if (error instanceof NodeError) {
          const status = error.code === "not_found" ? 404 : error.code === "conflict" ? 409 : 400;
          return pacError(status, error.code, error.text);
        }
        ctx.log.error("pac.nodes: route failed", { error: String(error) });
        return pacError(500, "internal", String((error as Error)?.message ?? error));
      };
      return [
        {
          method: "GET",
          path: "/pac/nodes",
          handle: async () => json({ devices: ensure(ctx).list() }),
        },
        {
          method: "POST",
          path: "/pac/nodes/register",
          handle: async (request) => {
            try {
              const body = (await request.json()) as DeviceRegister & { deviceId?: string };
              return json(ensure(ctx).register(body));
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          method: "POST",
          path: "/pac/nodes/:id/jobs",
          auth: "terminal",
          handle: async (req, { params, caller }) => {
            if (caller.kind !== "user" || caller.threadId || caller.botId)
              return pacError(403, "forbidden", "User session required");
            try {
              const body = await readBoundedJson(req, 32768);
              const result = ensure(ctx).enqueueJob(params.id ?? "", body);
              return json(result.job, result.created ? 202 : 200);
            } catch (error) {
              return handleError(error);
            }
          },
        },
        {
          method: "GET",
          path: NODES.jobs,
          auth: "terminal",
          handle: async (_req, { caller, url }) => {
            if (caller.kind !== "user" || caller.threadId || caller.botId)
              return pacError(403, "forbidden", "User session required");
            return json({
              jobs: ensure(ctx).jobs.list(url.searchParams.get("deviceId") ?? undefined),
            });
          },
        },
        {
          method: "GET",
          path: "/pac/nodes/jobs/:callId",
          auth: "terminal",
          handle: async (_req, { caller, params }) => {
            if (caller.kind !== "user" || caller.threadId || caller.botId)
              return pacError(403, "forbidden", "User session required");
            try {
              const response = json(ensure(ctx).jobs.get(params.callId ?? ""));
              response.headers.set("cache-control", "no-store");
              return response;
            } catch (error) {
              return handleError(error);
            }
          },
        },
        {
          method: "GET",
          path: "/pac/nodes/usage",
          handle: async (_request, { url }) => {
            const deviceId = url.searchParams.get("deviceId") ?? undefined;
            const limit = Number(url.searchParams.get("limit") ?? "") || undefined;
            return json({
              records: ensure(ctx).store.usage({
                ...(deviceId ? { deviceId } : {}),
                ...(limit ? { limit } : {}),
              }),
            });
          },
        },
        {
          method: "DELETE",
          path: "/pac/nodes/:id",
          handle: async (_request, { params }) => {
            const id = params.id ?? "";
            const service = ensure(ctx);
            if (!service.store.get(id)) return pacError(404, "not_found", "device not found");
            service.remove(id);
            return json({ ok: true });
          },
        },
        {
          method: "POST",
          path: "/pac/nodes/:id/invoke",
          handle: async (request, { params, caller }) => {
            try {
              const body = (await request.json()) as {
                cap?: unknown;
                operationId?: unknown;
                args?: unknown;
                timeoutMs?: unknown;
              };
              const cap = str(body.cap);
              if (!cap) return pacError(400, "invalid", "cap is required");
              const args =
                body.args && typeof body.args === "object"
                  ? (body.args as Record<string, unknown>)
                  : {};
              const timeoutMs = typeof body.timeoutMs === "number" ? body.timeoutMs : undefined;
              if (body.operationId !== undefined && typeof body.operationId !== "string")
                return pacError(400, "invalid", "invalid operationId");
              const result = await ensure(ctx).invoke(params.id ?? "", cap, args, {
                ...(typeof body.operationId === "string" ? { operationId: body.operationId } : {}),
                ...(timeoutMs ? { timeoutMs } : {}),
                ...(caller.threadId ? { threadId: caller.threadId } : {}),
                ...(caller.botId ? { botId: caller.botId } : {}),
                initiator:
                  caller.kind === "user" ? "user" : caller.kind === "bot" ? "bot" : "agent",
              });
              return json(result);
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          // 设置 · 设备协同：勾选 / 取消勾选、分工说明、接单偏好（2.8：取消立即生效，勾上要设备本机确认）
          method: "POST",
          path: "/pac/nodes/:id/grants",
          handle: async (request, { params, caller }) => {
            try {
              const body = (await request.json()) as { ops?: unknown; reason?: unknown };
              if (!Array.isArray(body.ops)) return pacError(400, "invalid", "ops must be an array");
              return json(
                await ensure(ctx).requestGrants(params.id ?? "", body.ops as DeviceGrantsOp[], {
                  requestedBy: caller.label ?? "App",
                  ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
                }),
              );
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          method: "POST",
          path: "/pac/nodes/:id/pause",
          handle: async (request, { params, caller }) => {
            try {
              const body = (await request.json()) as { paused?: unknown };
              const paused = body.paused !== false;
              return json(
                await ensure(ctx).requestGrants(params.id ?? "", [{ op: "pause", value: paused }], {
                  requestedBy: caller.label ?? "App",
                }),
              );
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          method: "POST",
          path: "/pac/nodes/calls/:callId/cancel",
          handle: async (_request, { params, caller }) => {
            if (caller.kind !== "user" || caller.threadId || caller.botId)
              return pacError(403, "forbidden", "User session required");
            const ok = ensure(ctx).cancel(params.callId ?? "", "在 App 里停止");
            return ok ? json({ ok: true }) : pacError(404, "not_found", "no such call");
          },
        },
        {
          method: "GET",
          path: "/pac/nodes/forwards",
          handle: async () => json({ forwards: ensure(ctx).listForwards() }),
        },
        {
          method: "POST",
          path: "/pac/nodes/forwards",
          handle: async (request, { caller }) => {
            try {
              const body = (await readBoundedJson(request, 4096)) as {
                device?: unknown;
                deviceId?: unknown;
                port?: unknown;
                localPort?: unknown;
              } | null;
              if (!body || typeof body.port !== "number")
                return pacError(400, "invalid", "device and port are required");
              const deviceId = str(body.deviceId);
              if (
                body.deviceId !== undefined &&
                (!deviceId ||
                  !/^[A-Za-z0-9._:-]{1,128}$/u.test(deviceId) ||
                  body.device !== undefined)
              )
                return pacError(400, "invalid", "Specify a single device ID");
              const device = deviceId ? { deviceId } : str(body.device);
              if (!device || (body.localPort !== undefined && typeof body.localPort !== "number"))
                return pacError(400, "invalid", "Invalid device or local port");
              const result = await ensure(ctx).openForward(device, body.port, {
                ...(typeof body.localPort === "number" ? { localPort: body.localPort } : {}),
                ...(caller.threadId ? { threadId: caller.threadId } : {}),
                initiator: "user",
              });
              return result.forward ? json(result.forward) : json(result, 409);
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          method: "DELETE",
          path: "/pac/nodes/forwards/:callId",
          handle: async (_request, { params }) =>
            ensure(ctx).closeForward(params.callId ?? "", "在 App 里关闭")
              ? json({ ok: true })
              : pacError(404, "not_found", "no such forward"),
        },
        {
          method: "POST",
          path: "/pac/nodes/select",
          handle: async (request) => {
            try {
              const body = (await request.json()) as {
                need?: unknown;
                device?: unknown;
                dataDevice?: unknown;
              };
              const need = Array.isArray(body.need)
                ? body.need.filter((n): n is string => typeof n === "string")
                : [];
              return json(
                ensure(ctx).select(need, {
                  ...(str(body.device) ? { named: String(body.device) } : {}),
                  ...(str(body.dataDevice) ? { dataDevice: String(body.dataDevice) } : {}),
                }),
              );
            } catch (error) {
              if (error instanceof SyntaxError)
                return pacError(400, "invalid", "body must be JSON");
              return handleError(error);
            }
          },
        },
        {
          method: "POST",
          path: "/pac/nodes/run",
          handle: async (request, { caller }) => {
            let body: DeviceRunRequest;
            try {
              body = (await request.json()) as DeviceRunRequest;
            } catch {
              return pacError(400, "invalid", "body must be JSON");
            }
            return runResponse(
              ctx,
              { ...body, ...(caller.threadId ? { threadId: caller.threadId } : {}) },
              caller.botId,
            );
          },
        },
        {
          // The `pac` CLI on the cloud computer (token in ~/.config/pac/cli.json).
          method: "POST",
          path: "/pac/cli/run",
          auth: false,
          handle: async (request) => {
            if (!cliAuthorized(request)) return pacError(401, "unauthorized", "bad CLI token");
            let body: DeviceRunRequest;
            try {
              body = (await request.json()) as DeviceRunRequest;
            } catch {
              return pacError(400, "invalid", "body must be JSON");
            }
            const botId = body.threadId
              ? await readService(ctx, "bots")?.botIdForThread?.(body.threadId)
              : undefined;
            return runResponse(ctx, body, typeof botId === "string" ? botId : undefined);
          },
        },
        {
          method: "GET",
          path: "/pac/cli/devices",
          auth: false,
          handle: async (request) => {
            if (!cliAuthorized(request)) return pacError(401, "unauthorized", "bad CLI token");
            return json({ devices: ensure(ctx).list() });
          },
        },
        {
          method: "GET",
          path: "/pac/cli/remote-devices",
          auth: false,
          handle: async (request) => {
            if (!cliAuthorized(request)) return pacError(401, "unauthorized", "bad CLI token");
            const link = readService(ctx, "computer-link");
            const list = await link?.remoteDevicesForCli();
            if (!cliAuthorized(request)) return pacError(401, "unauthorized", "bad CLI token");
            if (!list || link !== readService(ctx, "computer-link"))
              return pacError(503, "device_access_unavailable", "Cannot verify device access.");
            return json(list, 200, { "cache-control": "no-store" });
          },
        },
      ];
    },

    tools(ctx): PacTool[] {
      const tmpFile = (content: string) => {
        const dir = NodePath.join(ctx.dataDir, "tmp", "device-out");
        NodeFS.mkdirSync(dir, { recursive: true });
        const file = NodePath.join(dir, `${NodeCrypto.randomUUID()}.bin`);
        NodeFS.writeFileSync(file, content, { mode: 0o600 });
        return file;
      };
      return [
        {
          name: "pac_device_list",
          description:
            '列出这台云电脑的协同设备：是否在线、状态（available / busy / paused / offline）、借出了哪些能力（cap）、分工说明（roleNote，每次都要读）、谁在用、接单偏好。调用其他 pac_device_* 工具前先看这里。给 need（如 ["gpu"]）时按 2.11 的规则排好序：candidates 是能用的设备（第一台最合适），excluded 写明每台为什么不行。没有合适的设备时不要悄悄改在云电脑上做，先告诉用户。',
          inputSchema: {
            type: "object",
            properties: {
              onlineOnly: { type: "boolean", description: "只列在线设备" },
              need: {
                type: "array",
                items: { type: "string" },
                description:
                  "这件事需要的能力：gpu、camera、mic、screen、exec、run、terminal、files、forward，或具体的 cap 名",
              },
              device: { type: "string", description: "用户点名的设备（不合格时报原因，不换别的）" },
              dataDevice: { type: "string", description: "数据所在的设备（排在前面）" },
            },
            additionalProperties: false,
          },
          readOnly: true,
          approval: "never",
          core: false,
          handler: async (args) => {
            const service = ensure(ctx);
            const devices = service.list();
            const need = Array.isArray(args.need)
              ? args.need.filter((n): n is string => typeof n === "string")
              : undefined;
            return {
              devices: (args.onlineOnly === true ? devices.filter((d) => d.online) : devices)
                .toSorted((a, b) => Number(b.online) - Number(a.online))
                .map((d) => ({
                  deviceId: d.deviceId,
                  name: d.name,
                  os: d.os,
                  online: d.online,
                  status: d.status,
                  caps: d.caps,
                  ...(d.roleNote ? { roleNote: d.roleNote } : {}),
                  ...(d.routing ? { routing: d.routing } : {}),
                  ...(d.load ? { load: d.load } : {}),
                  ...(d.active.length > 0
                    ? { inUse: d.active.map((a) => ({ cap: a.cap, queuedReason: a.queuedReason })) }
                    : {}),
                  ...(d.outdated ? { outdated: "pac-node 版本较旧，只借出它认识的能力" } : {}),
                  path: d.path,
                  ...(d.lastSeen ? { lastSeen: d.lastSeen } : {}),
                })),
              ...(need
                ? {
                    selection: service.select(need, {
                      ...(str(args.device) ? { named: String(args.device) } : {}),
                      ...(str(args.dataDevice) ? { dataDevice: String(args.dataDevice) } : {}),
                    }),
                  }
                : {}),
            };
          },
        },
        {
          name: "pac_device_camera_capture",
          description:
            "用协同设备的相机拍一张照片，存成项目产物并返回 artifactPath。相机独占，正被占用时会排队。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              camera: { type: "string", description: "相机名或 ID，默认系统默认相机" },
              purpose: { type: "string", description: "用途说明，设备会显示给用户" },
              timeoutSec: timeoutProp,
              saveTo: saveToProp,
            },
            required: ["device"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) =>
            callFromTool(ctx, caller, args, "camera.capture", {
              ...(str(args.camera) ? { camera: args.camera } : {}),
              ...(str(args.purpose) ? { purpose: args.purpose } : {}),
            }),
        },
        {
          name: "pac_device_exec",
          description:
            "在协同设备的授权工作目录里执行一条命令，等到结束，返回退出码和输出（很长时只留开头和结尾）。设备本机还会再检查授权和禁用命令。" +
            "只用于借出了「终端」能力的协同设备；设备在 pac_link_devices 里可以控制时，开发用的命令走 pac_build_run。",
          inputSchema: {
            type: "object",
            properties: {
              operationId: operationProp,
              device: deviceProp,
              command: { type: "string", description: "要执行的命令行" },
              cwd: { type: "string", description: "设备上的工作目录（须在授权范围内）" },
              timeoutSec: timeoutProp,
            },
            required: ["device", "command"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) => {
            const command = str(args.command);
            if (!command) throw new Error("`command` is required");
            // pac-node's exec capability takes `cmd` (string or argv array).
            return callFromTool(ctx, caller, args, "exec", {
              cmd: command,
              ...(str(args.cwd) ? { cwd: args.cwd } : {}),
            }).then(clipExec);
          },
        },
        {
          name: "pac_device_file_read",
          description:
            "把协同设备授权目录里的一个文件（图片、数据、任何格式）传回云电脑存成产物，返回 artifactPath。要读设备上的代码或文本内容，用 pac_ws_read。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              path: { type: "string", description: "设备上的文件路径" },
              timeoutSec: timeoutProp,
              saveTo: saveToProp,
            },
            required: ["device", "path"],
            additionalProperties: false,
          },
          readOnly: true,
          approval: "by-policy",
          handler: (args, caller) => {
            const path = str(args.path);
            if (!path) throw new Error("`path` is required");
            return callFromTool(ctx, caller, args, "file.read", { path });
          },
        },
        {
          name: "pac_device_file_write",
          description:
            "把内容写到协同设备授权目录里的一个文件。给 content（文本）或 sourcePath（云电脑上的文件，相对家目录）。改设备上的代码用 pac_ws_edit / pac_ws_write。",
          inputSchema: {
            type: "object",
            properties: {
              operationId: operationProp,
              device: deviceProp,
              path: { type: "string", description: "设备上的目标路径" },
              content: { type: "string", description: "要写入的文本" },
              sourcePath: { type: "string", description: "云电脑上的源文件（相对家目录）" },
              timeoutSec: timeoutProp,
            },
            required: ["device", "path"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: async (args, caller) => {
            const path = str(args.path);
            if (!path) throw new Error("`path` is required");
            let sendFile: string;
            let cleanup = false;
            if (typeof args.content === "string") {
              sendFile = tmpFile(args.content);
              cleanup = true;
            } else if (str(args.sourcePath)) {
              sendFile = NodePath.resolve(ctx.homeDir, String(args.sourcePath));
              const rel = NodePath.relative(ctx.homeDir, sendFile);
              if (rel.startsWith("..") || NodePath.isAbsolute(rel))
                throw new Error("sourcePath must be inside the home directory");
              if (!NodeFS.statSync(sendFile).isFile()) throw new Error("sourcePath is not a file");
            } else {
              throw new Error("give `content` or `sourcePath`");
            }
            try {
              return await callFromTool(ctx, caller, args, "file.write", { path }, { sendFile });
            } finally {
              if (cleanup) NodeFS.rmSync(sendFile, { force: true });
            }
          },
        },
        {
          name: "pac_device_gpu_status",
          description: "查协同设备的显卡：型号、显存、占用。",
          inputSchema: {
            type: "object",
            properties: { device: deviceProp, timeoutSec: timeoutProp },
            required: ["device"],
            additionalProperties: false,
          },
          readOnly: true,
          approval: "never",
          handler: (args, caller) => callFromTool(ctx, caller, args, "gpu.status", {}),
        },
        {
          name: "pac_device_clipboard",
          description:
            "读或写协同设备的剪贴板（action: read | write）。设备在 pac_link_devices 里可以控制时，用 pac_link_clipboard_read / pac_link_clipboard_write。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              action: { type: "string", enum: ["read", "write"] },
              text: { type: "string", description: "write 时写入的文本" },
              timeoutSec: timeoutProp,
            },
            required: ["device", "action"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) => {
            if (args.action === "write") {
              if (typeof args.text !== "string") throw new Error("`text` is required for write");
              return callFromTool(ctx, caller, args, "clipboard.write", { text: args.text });
            }
            return callFromTool(ctx, caller, args, "clipboard.read", {});
          },
        },
        {
          name: "pac_device_notify",
          description: "在协同设备上弹一条系统通知。",
          inputSchema: {
            type: "object",
            properties: {
              operationId: operationProp,
              device: deviceProp,
              title: { type: "string" },
              body: { type: "string" },
              timeoutSec: timeoutProp,
            },
            required: ["device", "title"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "never",
          handler: (args, caller) =>
            callFromTool(ctx, caller, args, "notify", {
              title: String(args.title ?? ""),
              // pac-node's notify takes `message`.
              message: String(args.body ?? args.title ?? ""),
            }),
        },
        {
          name: "pac_device_mic_record",
          description:
            "用协同设备的麦克风录一段音频（WAV，默认 5 秒，最多 120 秒），存成项目产物并返回 artifactPath。麦克风独占，正被占用时排队。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              seconds: { type: "number", description: "录多久，秒" },
              purpose: { type: "string", description: "用途说明，设备会显示给用户" },
              timeoutSec: timeoutProp,
              saveTo: saveToProp,
            },
            required: ["device"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) =>
            callFromTool(ctx, caller, args, "mic.record", {
              ...(typeof args.seconds === "number" ? { seconds: args.seconds } : {}),
              ...(str(args.purpose) ? { purpose: args.purpose } : {}),
            }),
        },
        {
          name: "pac_device_screen_snapshot",
          description:
            "截一张协同设备的屏幕（PNG），存成项目产物并返回 artifactPath。风险高，默认不借出。要看着屏幕操作键鼠时用 pac_link_screen_snapshot：它直接返回图片，坐标和 pac_link_screen_input 对应。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              display: { type: "number", description: "第几块屏幕，从 1 开始，默认主屏" },
              timeoutSec: timeoutProp,
              saveTo: saveToProp,
            },
            required: ["device"],
            additionalProperties: false,
          },
          readOnly: true,
          approval: "by-policy",
          handler: (args, caller) =>
            callFromTool(
              ctx,
              caller,
              args,
              "screen.snapshot",
              typeof args.display === "number" ? { display: args.display } : {},
            ),
        },
        {
          name: "pac_device_forward_open",
          description:
            "把协同设备本机端口上的服务（如 Ollama 的 11434、ComfyUI）借给云电脑：返回云电脑上的 127.0.0.1:localPort，访问它就等于访问设备上的端口。端口必须在设备的授权里。用完调用 pac_device_forward_close。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              port: { type: "number", description: "设备上的端口" },
              localPort: { type: "number", description: "云电脑上想用的端口，默认随机" },
              timeoutSec: timeoutProp,
            },
            required: ["device", "port"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: async (args, caller) => {
            const device = str(args.device);
            if (!device || typeof args.port !== "number")
              throw new Error("`device` and `port` are required");
            const result = await ensure(ctx).openForward(device, args.port, {
              ...(typeof args.localPort === "number" ? { localPort: args.localPort } : {}),
              ...(typeof args.timeoutSec === "number" ? { timeoutMs: args.timeoutSec * 1000 } : {}),
              ...(caller.threadId ? { threadId: caller.threadId } : {}),
              ...(caller.botId ? { botId: caller.botId } : {}),
              initiator: caller.botId ? "bot" : "agent",
            });
            return result.forward
              ? { ...result.forward, url: `http://127.0.0.1:${result.forward.localPort}` }
              : result;
          },
        },
        {
          name: "pac_device_forward_close",
          description: "关掉一个用 pac_device_forward_open 借来的端口（参数是它返回的 callId）。",
          inputSchema: {
            type: "object",
            properties: { callId: { type: "string" } },
            required: ["callId"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "never",
          handler: async (args) => ({
            closed: ensure(ctx).closeForward(String(args.callId ?? ""), "closed by agent"),
          }),
        },
        {
          name: "pac_device_run",
          description:
            "在协同设备上跑一条重命令（和命令行 `pac run --on 设备 -- 命令` 一样）：先把项目目录同步到设备的授权工作目录（遵守 .gitignore），在终端流里执行，再把新产生或改过的文件同步回项目目录。返回退出码、输出的最后一段和产物列表。设备的禁用命令会被拒绝。没有合适的设备时报错，不会在云电脑上代跑。要看实时输出，在终端里用 `pac run`。",
          inputSchema: {
            type: "object",
            properties: {
              device: { type: "string", description: "设备名或 ID；不给时按 need 自动选" },
              need: {
                type: "array",
                items: { type: "string" },
                description: '例如 ["gpu"]：独占设备的显卡',
              },
              command: { type: "string", description: "要执行的命令行" },
              projectDir: { type: "string", description: "项目目录（相对家目录），默认当前项目" },
              sync: { type: "boolean", description: "先同步项目目录，默认 true" },
              timeoutSec: { type: "number", description: "最长运行秒数，默认 3600" },
            },
            required: ["command"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: async (args, caller) => {
            const command = str(args.command);
            if (!command) throw new Error("`command` is required");
            const project = str(args.projectDir);
            if (!project) throw new Error("`projectDir` is required");
            const events: DeviceRunEvent[] = [];
            let output = "";
            const exitCode = await runOnDevice(
              {
                node: ensure(ctx),
                homeDir: ctx.homeDir,
                dataDir: ctx.dataDir,
                ...(caller.botId ? { botId: caller.botId } : {}),
              },
              {
                projectDir: project,
                command,
                ...(str(args.device) ? { device: String(args.device) } : {}),
                ...(Array.isArray(args.need)
                  ? { need: args.need.filter((n): n is string => typeof n === "string") }
                  : {}),
                ...(args.sync === false ? { sync: false } : {}),
                ...(typeof args.timeoutSec === "number" ? { timeoutSec: args.timeoutSec } : {}),
                ...(caller.threadId ? { threadId: caller.threadId } : {}),
              },
              (event) => {
                if (event.type === "output") output = (output + event.data).slice(-16_000);
                else events.push(event);
              },
            );
            return { exitCode, output, events };
          },
        },
        {
          name: "pac_device_open_url",
          description: "在协同设备的默认浏览器里打开一个 http(s) 网址。PAC 通道模式下禁用。",
          inputSchema: {
            type: "object",
            properties: { device: deviceProp, url: { type: "string" }, timeoutSec: timeoutProp },
            required: ["device", "url"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) =>
            callFromTool(ctx, caller, args, "open_url", { url: String(args.url ?? "") }),
        },
        {
          name: "pac_device_invoke",
          description:
            "通用的设备能力调用：按 cap 名（如 screen.snapshot、gpu.exclusive）调用协同设备借出的任意能力。产生文件的能力返回 artifactPath。",
          inputSchema: {
            type: "object",
            properties: {
              device: deviceProp,
              cap: { type: "string", description: "能力名，见 pac_device_list 的 caps" },
              args: { type: "object", description: "能力参数" },
              timeoutSec: timeoutProp,
              saveTo: saveToProp,
            },
            required: ["device", "cap"],
            additionalProperties: false,
          },
          readOnly: false,
          approval: "by-policy",
          handler: (args, caller) => {
            const cap = str(args.cap);
            if (!cap) throw new Error("`cap` is required");
            if (cap === "file.write") throw new Error("use pac_device_file_write for file.write");
            const capArgs =
              args.args && typeof args.args === "object"
                ? (args.args as Record<string, unknown>)
                : {};
            const call = callFromTool(ctx, caller, args, cap, capArgs);
            return cap === "exec" ? call.then(clipExec) : call;
          },
        },
      ];
    },
  };
}

export const nodesModule: PacModule = createNodesModule();

export type { InvokeOptions };
