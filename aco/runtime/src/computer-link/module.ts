// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- This plain TypeScript PAC module owns its refresh timers outside the Effect runtime.
/**
 * computer-link (01 连接 · 设备链接): the Agent on this cloud computer works on the account's
 * devices over ssh. Needs the control plane settings the ingress module reads; without them it
 * stays off. PAC_NODE_BIN, PAC_NODE_SOCKS (127.0.0.1:1055) and PAC_NODE_STATUS (127.0.0.1:1056)
 * point at the cloud pac-node. The 设备协同 device channel (nodes/) is a separate thing.
 */
import {
  COMPUTER_LINK,
  isPacScreenOpenId,
  type FileEntry,
  type FileSource,
  type PacDeviceFileImport,
  type PacLinkedDevice,
  type PacLinkProjectInput,
  type PacProjectDeviceConfigInput,
  type PacProjectDeviceTarget,
} from "@t3tools/pac-contracts";

import type { IngressConfig } from "../ingress/client.ts";
import { readIngressConfig } from "../ingress/module.ts";
import {
  json,
  PAC_MCP_CONTENT,
  type PacCaller,
  type PacModule,
  type PacRuntimeContext,
  withPacMcpText,
} from "../module.ts";
import type { PacToolkitService } from "../runtime.ts";
import { clipOutput, isRecord, PacHttpError, readJson, requireString } from "../util.ts";
import {
  SCREEN_DEFAULT_WIDTH,
  SCREEN_MAX_ACTIONS,
  screenActions,
  screenDisplay,
  screenMaxWidth,
  screenRegion,
  screenWindowId,
} from "./screen.ts";
import { computerUseState, setComputerUse } from "./computerUse.ts";
import { isWindowQuery } from "./screenProtocol.ts";
import { ProjectDeviceConfigStore } from "./projectDeviceConfig.ts";
import { ComputerLinkService, type ComputerLinkOptions } from "./service.ts";
import {
  batchScript,
  DeviceWorkspaceService,
  formatWsReadManyMcpText,
  formatWsReadMcpText,
  joinDevicePath,
  splitDevicePath,
  type WsEditHunk,
  type WsReadResult,
} from "./workspaceTools.ts";

const CLOUD_PRIMARY_EAGER_TOOLS = new Set([
  "pac_build_run",
  "pac_build_status",
  "pac_build_cancel",
  "pac_target_sync",
]);

const PROJECTS_CACHE_MS = 30_000;
const DEVICES_CACHE_MS = 10_000;
const EAGER_CACHE_MS = 15_000;

const DEVICE_PRIMARY_EAGER_TOOLS = new Set([
  "pac_ws_read",
  "pac_ws_read_many",
  "pac_ws_edit",
  "pac_ws_write",
  "pac_ws_search",
  "pac_ws_glob",
  "pac_build_run",
  "pac_build_status",
  "pac_build_cancel",
  "pac_target_sync",
]);

export interface ComputerLinkModuleOptions extends Partial<
  Pick<
    ComputerLinkOptions,
    | "env"
    | "fetch"
    | "run"
    | "probeSocks"
    | "spawnSftp"
    | "spawnRemoteHash"
    | "sftpTimeoutMs"
    | "clock"
  >
> {
  /** null: not configured. Omitted: read from the environment and /etc/pac/runtime.env. */
  config?: IngressConfig | null;
  /** 0 turns the periodic sync off (tests ask with `?refresh=1`). */
  syncEveryMs?: number;
}

const deviceProp = { type: "string", description: "设备名，即 `ssh <名字>` 里的名字" };
const screenDeviceProp = {
  type: "string",
  description:
    "用户 @ 指定的设备别名。仅本地 Agent 操作它所在的 PAC 用 @local。不可填 VNC Agent 电脑或擅自换机。",
};
const wsDeviceProp = {
  type: "string",
  description: "设备名（见 pac_link_devices）。不给时用这个项目绑定的设备",
};
const pathProp = {
  type: "string",
  description: "相对绑定项目根目录的路径，或设备上的绝对路径（/…、~/…、C:\\…）",
};
const projectProp = { type: "string", description: "项目 id，默认当前会话的项目" };

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;
const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;

// The names below that are not in a tool's schema are the ones it had before; saved prompts
// and Bots still send them.
const pathArg = (args: Record<string, unknown>): string =>
  text(args.path) ?? text(args.file_path) ?? requireString(args, "path");

const lineRange = (args: Record<string, unknown>): [number | undefined, number | undefined] => {
  const start = int(args.offset) ?? int(args.startLine);
  const limit = int(args.limit);
  return [start, limit !== undefined ? (start ?? 1) + limit - 1 : int(args.endLine)];
};

const editHunks = (args: Record<string, unknown>): WsEditHunk[] => {
  const hunks: unknown[] = Array.isArray(args.edits) ? args.edits : [args];
  return hunks.map((hunk, index) => {
    const oldText = isRecord(hunk) ? (hunk.old_string ?? hunk.oldText) : undefined;
    const newText = isRecord(hunk) ? (hunk.new_string ?? hunk.newText) : undefined;
    if (typeof oldText !== "string" || typeof newText !== "string") {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`edits[${index}] needs old_string and new_string.`,
      );
    }
    const replaceAll = isRecord(hunk) && (hunk.replace_all ?? hunk.replaceAll) === true;
    return { oldText, newText, ...(replaceAll ? { replaceAll } : {}) };
  });
};
const displayProp = {
  type: "integer",
  minimum: 1,
  description: "第几块显示器，默认 1（主显示器）。有几块看 pac_link_screen_info",
};
const pixel = { type: "number", minimum: 0 };
const screenActionSchema = {
  type: "object",
  description:
    "一步。click {x,y,button?,count?,modifiers?}；move {x,y}；drag {x,y,toX,toY,button?}；mouse_down / mouse_up {x,y,button?}；" +
    "scroll {x,y,direction:up|down|left|right,amount?}；type {text}（任何文字，包括中文；\\n 是回车）；" +
    "key {keys:'cmd+space'|'Return'|'ctrl+shift+a',repeat?}；wait {ms<=5000}。",
  properties: {
    type: {
      type: "string",
      enum: ["click", "move", "drag", "mouse_down", "mouse_up", "scroll", "type", "key", "wait"],
    },
    x: pixel,
    y: pixel,
    toX: pixel,
    toY: pixel,
    button: { type: "string", enum: ["left", "right", "middle"] },
    count: { type: "integer", minimum: 1, maximum: 3 },
    modifiers: { type: "array", items: { type: "string", enum: ["cmd", "ctrl", "alt", "shift"] } },
    direction: { type: "string", enum: ["up", "down", "left", "right"] },
    amount: { type: "integer", minimum: 1, maximum: 30 },
    text: { type: "string" },
    keys: { type: "string" },
    repeat: { type: "integer", minimum: 1, maximum: 50 },
    ms: { type: "integer", minimum: 0, maximum: 5000 },
  },
  required: ["type"],
  additionalProperties: false,
};

/** The part of the files module's 上传 folder a device file is copied into. */
interface UploadsLike {
  importStream(name: string, body: ReadableStream<Uint8Array>, source: FileSource): Promise<string>;
  importToFolder?(input: {
    name: string;
    body: ReadableStream<Uint8Array>;
    source: FileSource;
    targetDir: string;
    onConflict?: "keep-both" | "replace" | "skip" | "fail";
  }): Promise<{ entry: FileEntry; skipped?: boolean }>;
}

export function createComputerLinkModule(options: ComputerLinkModuleOptions = {}): PacModule {
  let service: ComputerLinkService | undefined;
  let runtimeCtx: PacRuntimeContext | undefined;
  let configStore: ProjectDeviceConfigStore | undefined;
  let workspaceSvc: DeviceWorkspaceService | undefined;
  let unsubscribeEvents: (() => void) | undefined;
  let timer: ReturnType<typeof setInterval> | undefined;
  const threadProjectMap = new Map<string, { projectId?: string; workspaceRoot?: string }>();
  const projectRootMap = new Map<string, string>();
  const link = (): ComputerLinkService => {
    if (!service) throw new PacHttpError(503, "not_started", "computer-link is not running.");
    return service;
  };
  const cfgStore = (): ProjectDeviceConfigStore => {
    if (!configStore) throw new PacHttpError(503, "not_started", "computer-link is not running.");
    return configStore;
  };
  const ws = (): DeviceWorkspaceService => {
    if (!workspaceSvc) throw new PacHttpError(503, "not_started", "computer-link is not running.");
    return workspaceSvc;
  };
  let projectsCacheAt = 0;
  const refreshProjectsCache = async () => {
    if (Date.now() - projectsCacheAt < PROJECTS_CACHE_MS) return;
    try {
      const list = (await runtimeCtx?.projects?.()) ?? [];
      for (const proj of list) {
        if (proj.id && proj.path) projectRootMap.set(proj.id, proj.path);
      }
      projectsCacheAt = Date.now();
    } catch {
      // ignore
    }
  };
  const filesThreads = () =>
    runtimeCtx?.getService<{
      threads?: {
        info(id: string): { projectId?: string; worktreePath?: string | null; title?: string };
      };
    }>("files")?.threads;
  const resolveThread = (threadId: string): { projectId?: string; workspaceRoot?: string } => {
    const live = threadProjectMap.get(threadId);
    const tracked = filesThreads()?.info(threadId);
    const projectId = live?.projectId ?? tracked?.projectId;
    const workspaceRoot =
      live?.workspaceRoot ??
      tracked?.worktreePath ??
      (projectId ? projectRootMap.get(projectId) : undefined);
    return {
      ...(projectId ? { projectId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
    };
  };
  const eagerCache = new Map<string, { at: number; tools: ReadonlySet<string> }>();
  const eagerToolsForThread = (threadId: string): ReadonlySet<string> | null => {
    if (!configStore) return null;
    const cached = eagerCache.get(threadId);
    if (cached && Date.now() - cached.at < EAGER_CACHE_MS) return cached.tools;
    const meta = resolveThread(threadId);
    if (meta.projectId && !meta.workspaceRoot) {
      void refreshProjectsCache();
    }
    const cfg = configStore.resolveForProject(meta.projectId, meta.workspaceRoot, []);
    const tools =
      !cfg || cfg.targets.length === 0
        ? null
        : cfg.workspaceMode === "device-primary"
          ? DEVICE_PRIMARY_EAGER_TOOLS
          : CLOUD_PRIMARY_EAGER_TOOLS;
    if (tools !== null) {
      eagerCache.set(threadId, { at: Date.now(), tools });
    }
    return tools;
  };
  let devicesCache: { at: number; devices: PacLinkedDevice[] } | undefined;
  const clearDeviceCache = () => {
    devicesCache = undefined;
    workspaceSvc?.wsRpc.clearUnsupported();
  };
  const devicesCached = async (): Promise<PacLinkedDevice[]> => {
    if (devicesCache && Date.now() - devicesCache.at < DEVICES_CACHE_MS) {
      return devicesCache.devices;
    }
    const state = await link().state();
    for (const device of state.devices) ws().wsRpc.setPlatform(device.slug, device.os);
    devicesCache = { at: Date.now(), devices: state.devices };
    return state.devices;
  };
  const resolveContextForCaller = async (
    caller: PacCaller | undefined,
    explicitProjectId?: string,
  ) => {
    await refreshProjectsCache();
    const devices = await devicesCached();
    const threadMeta = caller?.threadId ? resolveThread(caller.threadId) : undefined;
    const projectId = explicitProjectId ?? threadMeta?.projectId;
    const workspaceRoot =
      threadMeta?.workspaceRoot ?? (projectId ? projectRootMap.get(projectId) : undefined);
    const config = cfgStore().resolveForProject(projectId, workspaceRoot, devices);
    return { config, localRoot: workspaceRoot ?? config?.workspaceRoot, devices };
  };

  /** The device a workspace tool works on: the named one, or the one bound to the project. */
  const wsTarget = async (args: Record<string, unknown>, caller: PacCaller | undefined) => {
    const ctxInfo = await resolveContextForCaller(caller, text(args.projectId));
    return ws().resolveTarget(
      ctxInfo.config,
      text(args.device) ?? text(args.target),
      ctxInfo.devices,
      "workspace",
    );
  };
  /** The ws-rpc root and the path under it for a path on that device. */
  const place = (target: PacProjectDeviceTarget, path: string | undefined) => {
    const own = path === undefined ? null : splitDevicePath(path);
    if (own) return { target, root: own.root, path: own.rel, own: true as const };
    if (!target.remoteRoot) {
      throw new PacHttpError(
        400,
        "missing_remote_root",
        PacHttpError.text`No project directory is bound on ${target.deviceSlug}: give an absolute device path (/…, ~/…).`,
      );
    }
    return { target, root: target.remoteRoot, path: path ?? ".", own: false as const };
  };
  const locate = async (
    args: Record<string, unknown>,
    caller: PacCaller | undefined,
    path: string | undefined,
  ) => place(await wsTarget(args, caller), path);

  return {
    name: "computer-link",

    async start(ctx) {
      const config =
        options.config === null
          ? undefined
          : (options.config ?? readIngressConfig({ ...process.env, PAC_INGRESS: undefined }));
      runtimeCtx = ctx;
      configStore = new ProjectDeviceConfigStore(ctx.dataDir);
      workspaceSvc = new DeviceWorkspaceService(undefined, ctx.dataDir);
      void refreshProjectsCache();
      if (ctx.threadEvents) {
        unsubscribeEvents = ctx.threadEvents.subscribe((event) => {
          if (event.type === "thread") {
            eagerCache.delete(event.threadId);
            if (event.deleted) {
              threadProjectMap.delete(event.threadId);
            } else {
              threadProjectMap.set(event.threadId, {
                ...(event.projectId ? { projectId: event.projectId } : {}),
                ...(event.worktreePath ? { workspaceRoot: event.worktreePath } : {}),
              });
            }
          }
        });
      }
      const every = options.syncEveryMs ?? 60_000;
      const env = options.env ?? process.env;
      service = new ComputerLinkService({
        homeDir: ctx.homeDir,
        dataDir: ctx.dataDir,
        log: ctx.log,
        config,
        ...(config && every > 0 && !env.PAC_DESKTOP_DEVICE_DIR && env.ELECTRON_RUN_AS_NODE !== "1"
          ? { onGatewayRefresh: clearDeviceCache }
          : {}),
        serverPort: ctx.serverPort,
        ...(options.env ? { env: options.env } : {}),
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.run ? { run: options.run } : {}),
        ...(options.probeSocks ? { probeSocks: options.probeSocks } : {}),
        ...(options.spawnSftp ? { spawnSftp: options.spawnSftp } : {}),
        ...(options.spawnRemoteHash ? { spawnRemoteHash: options.spawnRemoteHash } : {}),
        ...(options.sftpTimeoutMs !== undefined ? { sftpTimeoutMs: options.sftpTimeoutMs } : {}),
        ...(options.clock ? { clock: options.clock } : {}),
      });
      if (!config) {
        ctx.log.info(
          "pac.computer-link: not configured (no control plane URL / server id / token)",
        );
        return;
      }
      if (every <= 0) return;
      const current = service;
      void current.sync();
      timer = setInterval(() => void current.sync(), every);
      timer.unref?.();
    },

    async stop() {
      if (timer) clearInterval(timer);
      timer = undefined;
      unsubscribeEvents?.();
      unsubscribeEvents = undefined;
      workspaceSvc?.close();
      workspaceSvc = undefined;
      configStore = undefined;
      service?.stopScreenSessions();
      service = undefined;
    },

    service: () =>
      service
        ? Object.assign(service, {
            eagerToolsForThread,
            projectConfigStore: () => configStore,
            workspaceService: () => workspaceSvc,
          })
        : undefined,

    routes: (ctx) => [
      {
        method: "GET",
        path: COMPUTER_LINK.state,
        handle: async (_request, { url }) => {
          if (url.searchParams.get("refresh") === "1") await link().sync();
          const state = await link().state();
          const screenTarget = url.searchParams.get("screen");
          const target = state.devices.find((device) => device.slug === screenTarget);
          const withNodes = url.searchParams.get("node") === "1";
          if (!withNodes && !target)
            return json(
              state.available
                ? {
                    ...state,
                    canPrepareScreen: true,
                    canOpenScreen: true,
                    canPinDeviceMention: true,
                    canPinDeviceFiles: true,
                  }
                : state,
            );
          const prepare = url.searchParams.get("prepareScreen");
          const open = url.searchParams.get("screenOpen");
          const preparing = isPacScreenOpenId(prepare) && open === null && !withNodes;
          const launch = preparing
            ? { prepare: true, id: prepare }
            : isPacScreenOpenId(open) && prepare === null
              ? { prepare: false, id: open }
              : undefined;
          const [nodes, screens] = await Promise.all([
            withNodes ? link().nodeStates(state.devices) : null,
            target ? link().screenStates([target], launch) : null,
          ]);
          // The opener never needs a second copy of the device list or a session ticket.
          if (preparing) return json({ ok: true });
          return json({
            ...state,
            canPinDeviceMention: true,
            canPinDeviceFiles: true,
            ...(withNodes ? { canPrepareScreen: true, canOpenScreen: true } : {}),
            devices: state.devices.map((device) => ({
              ...device,
              ...(nodes ? { node: nodes.get(device.slug) ?? null } : {}),
              ...(device === target && screens ? { screen: screens.get(device.slug) ?? null } : {}),
            })),
          });
        },
      },
      {
        method: "GET",
        path: COMPUTER_LINK.screenWindows,
        handle: async (_request, { params }) =>
          json({ windows: await link().screenWindows(params.slug!, params.deviceId!) }),
      },
      // PAC: 远控电脑 switch (设置 · 硬件).
      {
        method: "GET",
        path: COMPUTER_LINK.computerUse,
        handle: async () => json(await computerUseState(ctx)),
      },
      {
        method: "PUT",
        path: COMPUTER_LINK.computerUse,
        handle: async (request) => {
          const body = await readJson<Record<string, unknown>>(request);
          return json(await setComputerUse(ctx, body.enabled as boolean));
        },
      },
      {
        method: "POST",
        path: COMPUTER_LINK.nodeUpdate,
        handle: async (_request, { params }) => json(await link().updateNode(params.slug!)),
      },
      {
        method: "POST",
        path: COMPUTER_LINK.appUpdate,
        handle: async (_request, { params }) => json(await link().updateApp(params.slug!)),
      },
      {
        method: "POST",
        path: COMPUTER_LINK.wake,
        auth: "session",
        handle: async (request, { params, caller }) => {
          if (caller.kind !== "user")
            throw new PacHttpError(403, "user_required", "请在 PAC 中操作设备。");
          const result = await link().wakeDevice(
            params.slug!,
            await readJson(request),
            request.signal,
          );
          return json({ result });
        },
      },
      {
        method: "GET",
        path: COMPUTER_LINK.updateProgress,
        handle: async () => json({ progress: link().updateProgress() }),
      },
      {
        method: "POST",
        path: COMPUTER_LINK.projects,
        handle: async (request, { params }) =>
          json(await link().addProject(params.slug!, await readJson<PacLinkProjectInput>(request))),
      },
      {
        method: "POST",
        path: COMPUTER_LINK.projectFiles,
        handle: async (request, { params }) => {
          const { name } = await readJson<{ name: string }>(request);
          return json(await link().createProjectFile(params.slug!, params.name!, name));
        },
      },
      {
        method: "DELETE",
        path: COMPUTER_LINK.project,
        handle: async (_request, { params }) => {
          link().removeProject(params.slug!, params.name!);
          return json({ ok: true });
        },
      },
      {
        method: "GET",
        path: COMPUTER_LINK.browse,
        handle: async (_request, { params, url }) =>
          json(await link().browse(params.slug!, url.searchParams.get("path") ?? undefined)),
      },
      {
        method: "POST",
        path: COMPUTER_LINK.importFile,
        handle: async (request, { params }) => {
          const body = await readJson<Record<string, unknown>>(request);
          const path = requireString(body, "path");
          const targetDir = typeof body.targetDir === "string" ? body.targetDir : undefined;
          const onConflict =
            typeof body.onConflict === "string"
              ? (body.onConflict as "keep-both" | "replace" | "skip" | "fail")
              : undefined;
          const uploads = runtimeCtx?.getService<{ uploads?: UploadsLike }>("files")?.uploads;
          if (!uploads) throw new PacHttpError(503, "not_started", "文件服务没有运行。");
          if (targetDir !== undefined && uploads.importToFolder) {
            const importToFolder = uploads.importToFolder.bind(uploads);
            const imported = await link().importFile(params.slug!, path, async (file, device) => {
              const placed = await importToFolder({
                name: file.name,
                body: file.body,
                source: {
                  kind: "device",
                  label: device.name,
                  deviceId: device.id,
                  at: new Date().toISOString(),
                },
                targetDir,
                ...(onConflict ? { onConflict } : {}),
              });
              return {
                path: placed.entry.path,
                name: placed.entry.name,
                size: placed.entry.size,
                ...(placed.skipped ? { skipped: true } : {}),
                entry: placed.entry,
              } satisfies PacDeviceFileImport;
            });
            return json(imported);
          }
          const imported = await link().importFile(params.slug!, path, async (file, device) => ({
            path: await uploads.importStream(file.name, file.body, {
              kind: "device",
              label: device.name,
              deviceId: device.id,
              at: new Date().toISOString(),
            }),
            size: file.size,
          }));
          return json({
            ...imported,
            name: imported.path.split("/").at(-1) ?? imported.path,
          } satisfies PacDeviceFileImport);
        },
      },
      {
        method: "GET",
        path: COMPUTER_LINK.projectConfigs,
        handle: async () => json({ configs: cfgStore().list() }),
      },
      {
        method: "GET",
        path: COMPUTER_LINK.projectConfig,
        handle: async (_request, { params, url }) => {
          const state = await link().state();
          const wsRoot = url.searchParams.get("workspaceRoot") ?? undefined;
          return json(cfgStore().resolveForProject(params.projectId!, wsRoot, state.devices));
        },
      },
      {
        method: "PUT",
        path: COMPUTER_LINK.projectConfig,
        handle: async (request, { params }) => {
          const body = await readJson<PacProjectDeviceConfigInput>(request);
          return json(cfgStore().upsert(params.projectId!, body));
        },
      },
      {
        method: "DELETE",
        path: COMPUTER_LINK.projectConfig,
        handle: async (_request, { params }) => {
          cfgStore().remove(params.projectId!);
          return json({ ok: true });
        },
      },
    ],

    tools: (ctx) => [
      {
        name: "pac_link_devices",
        description:
          "列出账户设备的名字、系统、在线状态、SSH 别名和授权。cloudComputers 是同账号的其他云电脑，authorized 为 false 表示尚未授权互联：用 t3_environment_link 请用户点一次授权，不能用 ssh 直连。找设备用 probe:false，省去逐台探测权限和版本。返回 localScreen 时可用它操作本地 Agent 所在的 PAC。已知用户 @ 的设备别名时直接截图，无需先列设备。",
        inputSchema: {
          type: "object",
          properties: {
            refresh: { type: "boolean", description: "先向控制面重新取一次" },
            probe: { type: "boolean", description: "探测各设备的屏幕支持和版本，默认 true" },
          },
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args) => {
          if (args.refresh === true) {
            await link().sync();
            clearDeviceCache();
          }
          const localScreen = link().localScreenDevice;
          const state = { ...(await link().state()), ...(localScreen ? { localScreen } : {}) };
          if (args.probe === false) return state;
          const [screens, nodes] = await Promise.all([
            link().screenStates(state.devices),
            link().nodeStates(state.devices),
          ]);
          return {
            ...state,
            devices: state.devices.map((device) => ({
              ...device,
              screen: screens.get(device.slug) ?? null,
              node: nodes.get(device.slug) ?? null,
            })),
          };
        },
      },
      {
        name: "pac_link_node_update",
        description:
          "只用于 Linux 服务器上没有 PAC 的无界面安装：把它的 pac-node 更新到账户现在发布的版本。云电脑经 ssh 把新程序传给设备；设备只装 PAC 签过名的版本，换好后自己重启，新版本起不来会自己换回原来的。设备的 node.updateAvailable 为真时才需要（见 pac_link_devices）。装了 PAC 的设备（Mac、Windows、Linux 桌面）用 pac_link_app_update。要等设备重启回来，通常一两分钟。",
        inputSchema: {
          type: "object",
          properties: { device: deviceProp },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args) => link().updateNode(requireString(args, "device")),
      },
      {
        name: "pac_link_app_update",
        description:
          "叫一台设备上的 PAC 检查并安装新版本（Mac、Windows、Linux 桌面）。App 自己下载，等那台设备上没有远控会话、也没有人在操作时安装并重启；这个工具最多等十分钟，回 updated、current（已是最新）、pending（已下载或还在进行，App 会自己继续）、failed 或 unsupported（无界面 Linux 服务器用 pac_link_node_update，旧版独立桌面节点改装 PAC；或设备上的 PAC 太旧，要先在那台设备上手动更新一次）。",
        inputSchema: {
          type: "object",
          properties: { device: deviceProp },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args) => link().updateApp(requireString(args, "device")),
      },
      {
        name: "pac_link_exec",
        description:
          "已由 pac_build_run 取代（它能转后台、记住目录）。经 ssh 在用户的设备上执行一条命令，等到结束，返回退出码和输出。",
        inputSchema: {
          type: "object",
          properties: {
            device: deviceProp,
            command: { type: "string", description: "要在设备上执行的命令行" },
            cwd: { type: "string", description: "设备上的工作目录（绝对路径或 ~ 开头）" },
            timeoutSec: { type: "number", description: "超时秒数，默认 120，最多 3600" },
          },
          required: ["device", "command"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        hidden: true,
        handler: async (args) => {
          const result = await link().exec(
            requireString(args, "device"),
            requireString(args, "command"),
            {
              ...(typeof args.cwd === "string" && args.cwd ? { cwd: args.cwd } : {}),
              ...(typeof args.timeoutSec === "number" ? { timeoutSec: args.timeoutSec } : {}),
            },
          );
          const stdout = clipOutput(result.stdout);
          const stderr = clipOutput(result.stderr);
          return {
            ...result,
            stdout: stdout.text,
            stderr: stderr.text,
            truncated: result.truncated || stdout.omittedBytes + stderr.omittedBytes > 0,
          };
        },
      },
      {
        name: "pac_link_file_read",
        description:
          "已由 pac_ws_read 取代（它按行读、带行号）。经 sftp 读用户设备上的一个文本文件（最多 1 MB）。",
        inputSchema: {
          type: "object",
          properties: {
            device: deviceProp,
            path: { type: "string", description: "设备上的文件路径（绝对路径或 ~ 开头）" },
          },
          required: ["device", "path"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        hidden: true,
        handler: async (args) =>
          link().readFile(requireString(args, "device"), requireString(args, "path")),
      },
      {
        name: "pac_link_file_write",
        description:
          "已由 pac_ws_write / pac_ws_edit 取代。经 sftp 把文本写到用户设备上的一个文件（覆盖；上级目录要已存在）。",
        inputSchema: {
          type: "object",
          properties: {
            device: deviceProp,
            path: { type: "string", description: "设备上的文件路径（绝对路径或 ~ 开头）" },
            content: { type: "string", description: "文件内容" },
          },
          required: ["device", "path", "content"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        hidden: true,
        handler: async (args) => {
          if (typeof args.content !== "string") {
            throw new PacHttpError(400, "invalid_argument", "content must be a string.");
          }
          return link().writeFile(
            requireString(args, "device"),
            requireString(args, "path"),
            args.content,
          );
        },
      },
      {
        name: "pac_link_screen_info",
        description:
          "用户设备的屏幕与键鼠现在能不能用：这个系统支不支持（supported）、有几块显示器和各自的大小、设备上的屏幕与键鼠开关、系统给 PAC 的「屏幕录制」和「辅助功能」许可（Mac 才有），以及还缺什么（advice）。开关和许可只能由用户在那台设备上打开。Mac 还会返回 desktopState。需要解锁时先用 pac_link_screen_show 请求整屏解锁。已授权的同一对话可以自动解锁，无需再次询问。此工具只检查状态，不接收密码。",
        inputSchema: {
          type: "object",
          properties: {
            device: screenDeviceProp,
            waitForUnlock: {
              type: "boolean",
              description:
                "仅在已发起远程 Mac 解锁请求后使用。被动等待最多 45 秒，仍需核对 desktopState。",
            },
          },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args) => {
          if (args.waitForUnlock !== undefined && typeof args.waitForUnlock !== "boolean") {
            throw new PacHttpError(400, "invalid_argument", "waitForUnlock 要是布尔值。");
          }
          return link().screenInfo(requireString(args, "device"), args.waitForUnlock === true);
        },
      },
      {
        name: "pac_link_screen_snapshot",
        description:
          "截取所选 Mac 或 Windows 的显示器，返回图片和宽高。已知目标就直接截图，首图不必探测其他设备。" +
          "整屏像素是 pac_link_screen_input 的坐标。用 snapshot:true 操作后会回图，可直接接着用。" +
          "看不清小字时给 region：只截上一张整屏截图上的这块矩形，图更清楚；之后输入的坐标仍按整屏截图算。设备的 screen.supported 为假时不能用（见 pac_link_devices）。",
        inputSchema: {
          type: "object",
          properties: {
            device: screenDeviceProp,
            display: displayProp,
            maxWidth: {
              type: "integer",
              minimum: 320,
              maximum: 4096,
              description: `图片最宽多少像素，默认 ${SCREEN_DEFAULT_WIDTH}。看不清小字时调大，或者用 region`,
            },
            region: {
              type: "object",
              description: "只截这一块：上一张整屏截图上的像素矩形",
              properties: { x: pixel, y: pixel, width: pixel, height: pixel },
              required: ["x", "y", "width", "height"],
              additionalProperties: false,
            },
          },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          const maxWidth = screenMaxWidth(args.maxWidth);
          const region = screenRegion(args.region);
          const { shot, data, mimeType } = await link().agentScreen.snapshot(
            requireString(args, "device"),
            {
              caller,
              display: screenDisplay(args.display),
              ...(maxWidth ? { maxWidth } : {}),
              ...(region ? { region } : {}),
            },
          );
          return { ...shot, [PAC_MCP_CONTENT]: [{ type: "image", data, mimeType }] };
        },
      },
      {
        name: "pac_link_screen_input",
        description:
          "在用户设备上操作鼠标和键盘：按顺序执行一组动作（点击、移动、拖动、滚动、输入文字、Mac 的 cmd+l 或 Windows 的 ctrl+l 等快捷键、等待）。" +
          "每批输入前先看同一设备、同一显示器的最新整屏图，坐标按该图左上角 0,0 计算。先等 pac_link_screen_snapshot 或上批回图完成。" +
          "只执行用户要求的操作。每次调用要花几秒，把无需中途判断的步骤合并成一次（例如点输入框、输入文字、按回车），传 snapshot:true 在同一次调用中返回操作后整屏，直接核对。后续操作依赖新画面时先看返回图。" +
          "结果带 settled 的设备会先等界面反应再截图：约 0.7 秒内有变化就等到画面停下，总共最多约 1.5 秒，在这台设备上不用为此加 wait。要等网络或更慢的结果时仍加 wait。settled:false 表示画面还在变。unchanged:true 表示画面暂时没变，不代表操作没生效，先重新截图核对，不要直接重做。userActive:true 表示动作已全部执行，但期间有人也用了键鼠，看图核对，下一步前先问用户。结果未知或回图失败时只重新截图，切勿重复输入。" +
          "有人正在设备前用键鼠时，输入不执行，结果是 error: user_active：停下来，过一会儿再截图看看或问用户，不要连着重试。设备的 screen.supported 为假时不能用。",
        inputSchema: {
          type: "object",
          properties: {
            device: screenDeviceProp,
            snapshot: {
              type: "boolean",
              description:
                "建议 true，执行后返回新整屏图。截图需单独审批时省略此项，输入后另行申请截图核对。",
            },
            actions: {
              type: "array",
              items: screenActionSchema,
              minItems: 1,
              maxItems: SCREEN_MAX_ACTIONS,
            },
            display: displayProp,
            maxWidth: {
              type: "integer",
              minimum: 320,
              maximum: 4096,
              description:
                "坐标所在的那张截图的 maxWidth。不给就用这块显示器上一次截图的值，一般不用给",
            },
          },
          required: ["device", "actions"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args, caller) => {
          const maxWidth = screenMaxWidth(args.maxWidth);
          if (args.snapshot !== undefined && typeof args.snapshot !== "boolean") {
            throw new PacHttpError(400, "invalid_argument", "snapshot 要是布尔值。");
          }
          const checkSnapshot = async () =>
            (await ctx
              .getService<PacToolkitService>("toolkit")
              ?.canCallWithoutApproval?.("pac_link_screen_snapshot", caller)) === true;
          const { result, image } = await link().agentScreen.input(
            requireString(args, "device"),
            screenActions(args.actions),
            {
              caller,
              display: screenDisplay(args.display),
              ...(maxWidth ? { maxWidth } : {}),
              ...(args.snapshot ? { checkSnapshot } : {}),
            },
          );
          if (!image) return result;
          return {
            ...result,
            snapshot: image.shot,
            [PAC_MCP_CONTENT]: [{ type: "image", data: image.data, mimeType: image.mimeType }],
          };
        },
      },
      {
        name: "pac_link_clipboard_read",
        description:
          "读用户设备剪贴板上的文字。设备不外发标了隐藏的内容（比如密码管理器复制的密码）。",
        inputSchema: {
          type: "object",
          properties: { device: screenDeviceProp },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args) => link().clipboardRead(requireString(args, "device")),
      },
      {
        name: "pac_link_clipboard_write",
        description:
          "把文字放到用户设备的剪贴板上（会替换那里原来的内容），例如再用 pac_link_screen_input 按粘贴键，普通文字和中文优先用 type 直接输入，避免覆盖剪贴板。最多 1 MiB。",
        inputSchema: {
          type: "object",
          properties: { device: screenDeviceProp, text: { type: "string" } },
          required: ["device", "text"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args) => {
          if (typeof args.text !== "string") {
            throw new PacHttpError(400, "invalid_argument", "text must be a string.");
          }
          return link().clipboardWrite(requireString(args, "device"), args.text);
        },
      },
      {
        name: "pac_link_windows",
        description:
          "列出用户设备上打开的窗口：id、应用、标题、位置大小（bounds）、在第几块显示器。给 focus 时先把那个窗口提到最前。之后要点里面的东西，先重新截屏。",
        inputSchema: {
          type: "object",
          properties: {
            device: screenDeviceProp,
            focus: {
              type: "string",
              description: "要提到最前的窗口 id（来自这个工具上一次列出的结果）",
            },
          },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args) =>
          link().windows(requireString(args, "device"), screenWindowId(args.focus)),
      },
      {
        name: "pac_link_screen_show",
        description:
          "请求在当前对话右侧栏展示设备实时画面。用户要求解锁 Mac、遇到系统授权弹窗或需要用户接手时先调用，不传 window。shown=true 仅表示请求已受理，无法确认客户端已显示。" +
          "用户说「展示」「给我看看」某台设备，或者在那台设备上编译、运行好一个 App 要用户看效果时调用。" +
          "给 window 时只显示那一个窗口：iOS/iPadOS 模拟器写 ios-simulator，安卓模拟器写 android-emulator，" +
          "其他 App 写程序名或 pac_link_windows 列出的窗口 id；Mac 桌面 App 想看整个屏幕时不给 window。" +
          "要先把窗口打开在当前桌面上。只是自己要看屏幕时用 pac_link_screen_snapshot，不用这个。",
        inputSchema: {
          type: "object",
          properties: {
            device: screenDeviceProp,
            requestUnlock: {
              type: "boolean",
              description:
                "用户要求解锁或已授权本对话自动解锁时设为 true，不能同时传 window。直连控制端有有效授权就自动提交，无需再次询问。首次由用户在远控窗口输入并选择是否授权。禁止在聊天或工具中索取密码。用 pac_link_screen_info 的 waitForUnlock 核实结果。",
            },
            window: {
              type: "string",
              description:
                "只显示这个窗口：ios-simulator、android-emulator、程序名（如 Simulator、Safari），或 pac_link_windows 的窗口 id。不给就显示整个屏幕。",
            },
          },
          required: ["device"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          if (args.requestUnlock !== undefined && typeof args.requestUnlock !== "boolean") {
            throw new PacHttpError(400, "invalid_argument", "requestUnlock 要是布尔值。");
          }
          if (args.requestUnlock === true) {
            if (args.window !== undefined) {
              throw new PacHttpError(400, "invalid_window", "解锁 Mac 需要展示整屏。");
            }
            if (
              caller.kind !== "thread" ||
              !caller.threadId ||
              !(await computerUseState(ctx)).enabled
            ) {
              throw new PacHttpError(
                403,
                "unlock_unavailable",
                "请在已开启远控电脑工具的对话中请求解锁。",
              );
            }
          }
          const window =
            args.window === undefined ? undefined : requireString(args, "window").trim();
          if (window !== undefined && !isWindowQuery(window)) {
            throw new PacHttpError(
              400,
              "invalid_window",
              "window 要是窗口 id、程序名或模拟器别名。",
            );
          }
          return link().screenShow(
            requireString(args, "device"),
            window || undefined,
            args.requestUnlock === true,
          );
        },
      },
      {
        name: "pac_ws_read",
        description:
          "读用户设备上的一个文本文件，带行号（代替 ssh cat/sed）。path 是相对绑定项目根目录的路径，或设备上的绝对路径（/…、~/…、C:\\…），绝对路径可以读项目外的文件。" +
          "不给 limit 时最多返回 400 行；返回 totalLines、truncated 和 etag（交给 pac_ws_edit 的 expectedEtag，防止覆盖用户刚改的内容）。",
        inputSchema: {
          type: "object",
          properties: {
            path: pathProp,
            offset: { type: "integer", minimum: 1, description: "从第几行开始读，默认 1" },
            limit: { type: "integer", minimum: 1, description: "读多少行，最多 2000" },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          required: ["path"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          const given = pathArg(args);
          const at = await locate(args, caller, given);
          const [start, end] = lineRange(args);
          const file = await ws().readFile(at.target, at.root, at.path, start, end);
          const out = at.own ? { ...file, path: given } : file;
          return withPacMcpText(out, formatWsReadMcpText(out));
        },
      },
      {
        name: "pac_ws_read_many",
        description:
          "一次读用户设备上的多个文件（最多 50 个），探索代码库时比逐个 pac_ws_read 快得多。每个文件的 path、offset、limit 和 pac_ws_read 一样；读不到的文件在它那一项里给 error，不影响其他文件。",
        inputSchema: {
          type: "object",
          properties: {
            files: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  path: pathProp,
                  offset: { type: "integer", minimum: 1 },
                  limit: { type: "integer", minimum: 1 },
                },
                required: ["path"],
                additionalProperties: false,
              },
              minItems: 1,
              maxItems: 50,
            },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          required: ["files"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          const target = await wsTarget(args, caller);
          const items = Array.isArray(args.files) ? args.files : [];
          const failed = (path: unknown, error: unknown) => ({
            path: typeof path === "string" ? path : "",
            error: error instanceof Error ? error.message : String(error),
          });
          // One bad entry or one unreadable root answers with `error` in its own items only.
          const answers: unknown[] = Array.from({ length: items.length });
          const placed = items.flatMap((item, index) => {
            try {
              if (!isRecord(item)) throw new Error("each file is an object with a path");
              const given = pathArg(item);
              const [startLine, endLine] = lineRange(item);
              return [{ index, given, at: place(target, given), startLine, endLine }];
            } catch (error) {
              answers[index] = failed(isRecord(item) ? item.path : undefined, error);
              return [];
            }
          });
          // ws.read_many takes one root per call: files under different roots go in separate calls.
          let transport: string | undefined;
          await Promise.all(
            [...Map.groupBy(placed, (item) => item.at.root)].map(async ([root, group]) => {
              try {
                const res = await ws().readMany(
                  target,
                  root,
                  group.map(({ at, startLine, endLine }) => ({
                    path: at.path,
                    ...(startLine !== undefined ? { startLine } : {}),
                    ...(endLine !== undefined ? { endLine } : {}),
                  })),
                );
                transport ??= res.transport;
                group.forEach((item, at) => {
                  const answer = res.files[at];
                  answers[item.index] = {
                    ...answer,
                    path: item.given,
                    ...(answer?.file ? { file: { ...answer.file, path: item.given } } : {}),
                  };
                });
              } catch (error) {
                for (const item of group) answers[item.index] = failed(item.given, error);
              }
            }),
          );
          const out = {
            target: target.deviceSlug,
            ...(transport ? { transport } : {}),
            files: answers as Array<{
              path: string;
              file?: Omit<WsReadResult, "target" | "transport">;
              error?: string;
            }>,
          };
          return withPacMcpText(out, formatWsReadManyMcpText(out));
        },
      },
      {
        name: "pac_ws_edit",
        description:
          "精确修改用户设备上的一个文件（代替 ssh sed/heredoc，不用处理 shell 转义）：edits 里每一项把 old_string 换成 new_string。old_string 要在文件里恰好出现一次，出现多次时多带几行上下文，或者用 replace_all 全部替换。" +
          "保持文件原来的 CRLF/LF 行尾。给了 expectedEtag 而文件已经变了时拒绝修改，重新 pac_ws_read 再改。path 的写法和 pac_ws_read 一样。",
        inputSchema: {
          type: "object",
          properties: {
            path: pathProp,
            edits: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  old_string: { type: "string", description: "要替换的原文，逐字符一致" },
                  new_string: { type: "string", description: "换成的内容" },
                  replace_all: {
                    type: "boolean",
                    description: "old_string 出现多次时全部替换（比如改名），默认 false",
                  },
                },
                required: ["old_string", "new_string"],
                additionalProperties: false,
              },
              minItems: 1,
            },
            expectedEtag: {
              type: "string",
              description: "上次 pac_ws_read 返回的 etag，用于防止覆盖用户本地刚改的内容",
            },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          required: ["path", "edits"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args, caller) => {
          const given = pathArg(args);
          const at = await locate(args, caller, given);
          const result = await ws().editFile(
            at.target,
            at.root,
            at.path,
            editHunks(args),
            text(args.expectedEtag),
          );
          return at.own ? { ...result, path: given } : result;
        },
      },
      {
        name: "pac_ws_write",
        description:
          "把整个文件内容写到用户设备上（新建或覆盖，自动创建缺失的上级目录）。改已有文件的一部分用 pac_ws_edit。path 的写法和 pac_ws_read 一样。",
        inputSchema: {
          type: "object",
          properties: {
            path: pathProp,
            content: { type: "string" },
            overwrite: { type: "boolean", description: "false 时文件已存在就报错，默认 true" },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          required: ["path", "content"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args, caller) => {
          if (typeof args.content !== "string") {
            throw new PacHttpError(400, "invalid_argument", "content must be a string.");
          }
          const given = pathArg(args);
          const at = await locate(args, caller, given);
          const result = await ws().writeFile(
            at.target,
            at.root,
            at.path,
            args.content,
            args.overwrite !== false,
          );
          return at.own ? { ...result, path: given } : result;
        },
      },
      {
        name: "pac_ws_search",
        description:
          "在用户设备上按内容搜索文件（ripgrep 正则，自动跳过 .git、node_modules），返回 {file, line, column, preview}。path 是要搜的目录：不给时搜绑定的项目，也可以给设备上的绝对路径搜项目外的目录。返回的 file 可以直接交给 pac_ws_read。",
        inputSchema: {
          type: "object",
          properties: {
            pattern: { type: "string", description: "正则表达式；literal 为 true 时按原文匹配" },
            path: { type: "string", description: "要搜的目录，写法和 pac_ws_read 的 path 一样" },
            glob: { type: "string", description: "只搜文件名匹配的文件，如 *.ts" },
            literal: { type: "boolean" },
            maxResults: { type: "integer", minimum: 1, maximum: 500, description: "默认 100" },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          required: ["pattern"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          const dir = text(args.path) ?? text(args.subPath);
          const at = await locate(args, caller, dir);
          const result = await ws().search(at.target, at.own ? dir! : at.root, {
            pattern: requireString(args, "pattern"),
            ...(!at.own && dir ? { subPath: dir } : {}),
            ...(typeof args.glob === "string" ? { glob: args.glob } : {}),
            ...(typeof args.literal === "boolean" ? { literal: args.literal } : {}),
            ...(typeof args.maxResults === "number" ? { maxResults: args.maxResults } : {}),
          });
          return at.own
            ? {
                ...result,
                matches: result.matches.map((match) => ({
                  ...match,
                  file: joinDevicePath(dir!, match.file),
                })),
              }
            : result;
        },
      },
      {
        name: "pac_ws_glob",
        description:
          '按文件名或最近修改时间找用户设备上的文件（自动跳过 .git、node_modules、dist、target、.cdp-profile、.DS_Store，并返回 isGitRepo）。查最近改了哪些文件时传 sortBy: "mtime"；返回的路径可直接交给 pac_ws_read / pac_ws_read_many。',
        inputSchema: {
          type: "object",
          properties: {
            pattern: { type: "string", description: "glob，如 **/*.test.ts；不给时列出全部文件" },
            path: { type: "string", description: "要找的目录，写法和 pac_ws_read 的 path 一样" },
            maxDepth: { type: "integer", minimum: 1 },
            limit: { type: "integer", minimum: 1, maximum: 2000, description: "默认 200" },
            sortBy: {
              type: "string",
              enum: ["path", "mtime"],
              description: "mtime 按最近修改时间倒序并返回 entries (mtimeMs/sizeBytes)，默认 path",
            },
            device: wsDeviceProp,
            projectId: projectProp,
          },
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args, caller) => {
          const dir = text(args.path) ?? text(args.subPath);
          const at = await locate(args, caller, dir);
          const sortBy =
            args.sortBy === "mtime"
              ? ("mtime" as const)
              : args.sortBy === "path"
                ? ("path" as const)
                : undefined;
          const result = await ws().glob(at.target, at.own ? dir! : at.root, {
            ...(typeof args.pattern === "string" ? { pattern: args.pattern } : {}),
            ...(!at.own && dir ? { subPath: dir } : {}),
            ...(typeof args.maxDepth === "number" ? { maxDepth: args.maxDepth } : {}),
            ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
            ...(sortBy ? { sortBy } : {}),
          });
          return at.own
            ? {
                ...result,
                files: result.files.map((file) => joinDevicePath(dir!, file)),
                ...(result.entries
                  ? {
                      entries: result.entries.map((entry) => ({
                        ...entry,
                        path: joinDevicePath(dir!, entry.path),
                      })),
                    }
                  : {}),
              }
            : result;
        },
      },
      {
        name: "pac_target_sync",
        description:
          "cloud-primary 模式下将云电脑工作区增量同步到 1..N 台绑定设备（Manifest-Diff + 流式 tar.gz，三端通用）。",
        inputSchema: {
          type: "object",
          properties: {
            targets: { type: "array", items: { type: "string" } },
            checkoutKey: { type: "string" },
            forceFull: { type: "boolean" },
            projectId: { type: "string" },
          },
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args, caller) => {
          const ctxInfo = await resolveContextForCaller(
            caller,
            typeof args.projectId === "string" ? args.projectId : undefined,
          );
          if (!ctxInfo.config || !ctxInfo.localRoot) {
            throw new PacHttpError(
              400,
              "missing_project_config",
              "Project device config or local workspace root not found.",
            );
          }
          return {
            results: await ws().syncTargets(
              ctxInfo.config,
              ctxInfo.localRoot,
              Array.isArray(args.targets) ? (args.targets as string[]) : undefined,
              typeof args.checkoutKey === "string" ? args.checkoutKey : undefined,
              args.forceFull === true,
            ),
          };
        },
      },
      {
        name: "pac_build_run",
        description:
          "在用户指定的设备上执行命令：编译、测试、git、装依赖或任何命令行操作（代替手拼 `ssh <设备> '…'`，命令原样交给设备的 shell，不用再转义一层）。" +
          "项目绑定了设备时默认在项目目录里跑；cloud-primary 模式会先自动同步改动，并把输出里的设备路径改写成云电脑上的相对路径。没绑定项目、或 cwd 是设备上的绝对路径时，给 device 就能在那台设备的任意目录里跑。" +
          "连续操作优先用 commands 一次交给设备执行。核对 deviceSlug、os、cwd 和 environment（设备端探测到的工具仅供参考）。同一会话同一台非 Windows 设备保留目录，跨调用不保留环境变量。" +
          "超过 waitSec 还没结束的命令转到后台：结果的 status 是 running，用 jobId 调 pac_build_status 继续等和取输出。outcome_unknown 或退出码缺失时先查回执或核对设备，不要重跑。输出很长时只返回开头和结尾。",
        inputSchema: {
          type: "object",
          properties: {
            command: { type: "string", description: "要执行的命令行" },
            commands: {
              type: "array",
              minItems: 1,
              maxItems: 32,
              items: { type: "string", minLength: 1 },
              description:
                "与 command、preset 三选一。在设备同一 shell 里依次执行，每步输出序号，首个非零退出码停止。Windows 每步限一行。",
            },
            preset: { type: "string", description: "项目设置里为设备配置的命令预设名" },
            device: {
              type: "string",
              description: "设备名（见 pac_link_devices）。不给时用项目绑定的构建设备",
            },
            targets: {
              type: "array",
              items: { type: "string" },
              description: "要在多台绑定设备上同时跑时用，代替 device",
            },
            cwd: {
              type: "string",
              description:
                "从哪个目录开始：相对项目根目录的子目录，或设备上的绝对路径（/…、~/…）。不给时接着上一次命令结束的目录",
            },
            env: { type: "object", additionalProperties: { type: "string" } },
            waitSec: {
              type: "integer",
              minimum: 0,
              maximum: 30,
              description: "同步等待秒数（默认 25s，超时转异步返回 jobId）",
            },
            skipSync: { type: "boolean" },
            projectId: projectProp,
          },
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args, caller) => {
          const command = text(args.command);
          const preset = text(args.preset);
          const commands = args.commands;
          if (
            [args.command, args.commands, args.preset].filter((v) => v !== undefined).length !==
              1 ||
            (!command && !preset && !Array.isArray(commands))
          ) {
            throw new PacHttpError(
              400,
              "invalid_argument",
              "请提供 command、commands 或 preset 中的一项。",
            );
          }
          if (
            (args.device !== undefined && (!text(args.device) || args.targets !== undefined)) ||
            (args.targets !== undefined &&
              (!Array.isArray(args.targets) ||
                !args.targets.length ||
                args.targets.some((name) => !text(name))))
          ) {
            throw new PacHttpError(400, "invalid_argument", "请指定一个 device 或非空的 targets。");
          }
          const ctxInfo = await resolveContextForCaller(caller, text(args.projectId));
          const named = text(args.device)
            ? [text(args.device)!]
            : ((args.targets as string[] | undefined) ?? []);
          const cwd = text(args.cwd);
          const shared = {
            ...(cwd !== undefined ? { cwd } : {}),
            ...(isRecord(args.env) ? { env: args.env as Record<string, string> } : {}),
            ...(typeof args.waitSec === "number" ? { waitSec: args.waitSec } : {}),
            ...(caller.threadId ? { session: caller.threadId } : {}),
          };
          const { config, devices } = ctxInfo;
          const targets =
            config && named.length === 0
              ? ws().selectBuildTargets(config)
              : (named.length > 0 ? named : [undefined]).map((name) =>
                  ws().resolveTarget(config, name, devices, "build"),
                );
          if (new Set(targets.map((t) => t.deviceSlug)).size !== targets.length) {
            throw new PacHttpError(400, "invalid_argument", "同一设备只能指定一次。");
          }
          // Validate the entire fan-out before the first sync or command starts.
          const plans = targets.map((target) => {
            const device = devices.find((d) => d.slug === target.deviceSlug);
            if (!device?.ready || !device.controlEnabled || device.os !== target.os) {
              throw new PacHttpError(
                403,
                "device_unavailable",
                `${target.deviceSlug} 未就绪、未授权或系统不匹配，请刷新 pac_link_devices 检查。不要改在云电脑上执行。`,
              );
            }
            const bound = config?.targets.includes(target);
            if (
              bound &&
              config?.targets.find((t) => t.id === target.id || t.deviceSlug === target.id) !==
                target
            ) {
              throw new PacHttpError(
                409,
                "ambiguous_target",
                "项目中存在重名设备目标，请检查项目绑定。",
              );
            }
            if (preset && (!bound || !target.presets?.some((p) => p.name === preset))) {
              throw new PacHttpError(
                400,
                "invalid_argument",
                PacHttpError.text`${target.deviceSlug} 未配置该命令预设。`,
              );
            }
            return {
              target,
              device,
              bound,
              script: Array.isArray(commands) ? batchScript(target.os, commands) : command,
            };
          });
          const results = await Promise.all(
            plans.map(async ({ target, device, bound, script }) => {
              try {
                const result =
                  config && bound
                    ? (
                        await ws().runBuild({
                          ...shared,
                          config,
                          targets: [target.id],
                          ...(ctxInfo.localRoot !== undefined
                            ? { localRoot: ctxInfo.localRoot }
                            : {}),
                          ...(script ? { command: script } : {}),
                          ...(preset ? { preset } : {}),
                          skipSync: args.skipSync === true,
                        })
                      )[0]!
                    : await ws().runOnDevice({ ...shared, target, command: script! });
                return { ...result, user: device.user, controlEnabled: device.controlEnabled };
              } catch (err) {
                if (plans.length === 1) throw err;
                // Never hide a sibling's successful receipt behind a rejected Promise.all.
                return {
                  deviceSlug: device.slug,
                  status: "outcome_unknown",
                  exitCode: null,
                  error: err instanceof Error ? err.message : String(err),
                };
              }
            }),
          );
          return { results };
        },
      },
      {
        name: "pac_build_status",
        description:
          "pac_build_run 返回 running 或 outcome_unknown 且有 jobId 时：查状态、等它结束（waitSec 最多 30 秒）、取新的输出。byteOffset 传上一次结果里的 byteOffset，只取之后的输出；eof 为真表示已经结束且输出取完。",
        inputSchema: {
          type: "object",
          properties: {
            jobId: { type: "string" },
            waitSec: { type: "integer", minimum: 0, maximum: 30 },
            byteOffset: { type: "integer", minimum: 0 },
          },
          required: ["jobId"],
          additionalProperties: false,
        },
        readOnly: true,
        approval: "never",
        handler: async (args) =>
          ws().buildStatus(
            requireString(args, "jobId"),
            typeof args.waitSec === "number" ? args.waitSec : 0,
            typeof args.byteOffset === "number" ? args.byteOffset : 0,
          ),
      },
      {
        name: "pac_build_cancel",
        description: "终止 pac_build_run 启动的还在跑的命令（连同它的子进程）。",
        inputSchema: {
          type: "object",
          properties: { jobId: { type: "string" } },
          required: ["jobId"],
          additionalProperties: false,
        },
        readOnly: false,
        approval: "by-policy",
        handler: async (args) => ws().buildCancel(requireString(args, "jobId")),
      },
    ],
  };
}

export const computerLinkModule = createComputerLinkModule();
