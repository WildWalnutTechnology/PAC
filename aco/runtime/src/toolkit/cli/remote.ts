// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch -- Standalone CLI without workspace dependencies or Effect.
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";

export const REMOTE_USAGE = `  pac remote list [--json]
      在 ACO 上查询当前云电脑已获授权的远程设备
  pac remote <control|view|files|terminal> <设备ID> [--computer 云电脑ID]
      依次为控制桌面、仅观看、远程文件、远程终端
      在 ACO 上生成链接。在主控电脑上加 --computer，提交给 PAC App 并手动确认`;

const devicePattern = /^tnd_[a-f0-9]{24}$/u;
const computerPattern = /^server-[a-zA-Z0-9-]{1,100}$/u;

interface RemoteDevice {
  id: string;
  name: string;
  os: string;
  online: boolean;
}

interface CliConfig {
  url: string;
  token: string;
}

/** This ships as plain TypeScript. Keep the validated projection independent of workspace packages. */
async function directory({ url, token }: CliConfig) {
  if (
    typeof url !== "string" ||
    !/^http:\/\/127\.0\.0\.1:\d{1,5}$/u.test(url) ||
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/u.test(token)
  )
    throw new Error("请使用本机 ACO 生成的 CLI 配置。");
  const response = await fetch(`${url}/pac/cli/remote-devices`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    if (response.status === 404) throw new Error("请更新 ACO 以查询远程设备。");
    throw new Error(`无法验证这台云电脑的设备授权（HTTP ${response.status}）。`);
  }
  const invalid = () => new Error("ACO 返回的远程设备清单无效。");
  const result = (await response.json().catch(() => undefined)) as
    | { computerId: string; devices: RemoteDevice[] }
    | undefined;
  if (
    typeof result?.computerId !== "string" ||
    !computerPattern.test(result.computerId) ||
    !Array.isArray(result.devices)
  )
    throw invalid();
  const ids = new Set<string>();
  const devices = result.devices.map((entry) => {
    if (
      typeof entry?.id !== "string" ||
      !devicePattern.test(entry.id) ||
      ids.has(entry.id) ||
      typeof entry.name !== "string" ||
      !["darwin", "windows", "linux"].includes(entry.os) ||
      typeof entry.online !== "boolean"
    )
      throw invalid();
    ids.add(entry.id);
    const name = entry.name
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ")
      .trim()
      .slice(0, 80);
    return { id: entry.id, name, os: entry.os, online: entry.online };
  });
  return { computerId: result.computerId, devices };
}

/** Launch the fixed PAC protocol through the OS. Never evaluate a shell line. */
async function openApp(link: string) {
  // oxlint-disable-next-line t3code/no-global-process-runtime -- The standalone controller CLI ships without the Effect host.
  const platform = process.platform;
  const run = NodeUtil.promisify(NodeChildProcess.execFile);
  const options = { timeout: 15_000, windowsHide: true };
  try {
    if (platform === "win32") {
      await run("rundll32.exe", ["url.dll,FileProtocolHandler", link], options);
    } else if (platform === "darwin") {
      await run("/usr/bin/open", [link], options);
    } else if (platform === "linux") {
      await run("xdg-open", [link], options);
    } else throw new Error("unsupported platform");
  } catch {
    throw new Error("无法打开远程链接，请在主控电脑上安装并启动 PAC App。");
  }
}

export async function remoteCommand(
  args: readonly string[],
  loadConfig: () => CliConfig,
  open: (link: string) => Promise<void> = openApp,
): Promise<string> {
  const [action, id, flag, computerId] = args;
  if (args.length === 1 && (action === "help" || action === "--help" || action === "-h"))
    return REMOTE_USAGE;
  if (action === "list" || action === "ls") {
    if (args.length !== 1 && !(args.length === 2 && id === "--json")) throw new Error(REMOTE_USAGE);
    const list = await directory(loadConfig());
    if (id === "--json") return JSON.stringify(list);
    return [
      `云电脑 ${list.computerId}`,
      ...(list.devices.length === 0
        ? ["没有已授权的远程设备。"]
        : list.devices.map((d) => `${d.id}\t${d.online ? "在线" : "离线"}\t${d.os}\t${d.name}`)),
    ].join("\n");
  }
  if (
    !(action === "control" || action === "view" || action === "files" || action === "terminal") ||
    !id ||
    !devicePattern.test(id)
  )
    throw new Error(REMOTE_USAGE);
  const link = (computer: string) => `pac://app/computers/${computer}/devices/${id}/${action}`;
  // ACO never launches an app on its own desktop. The user carries the link to the controller.
  if (args.length === 2) {
    const list = await directory(loadConfig());
    if (!list.devices.some((d) => d.id === id)) throw new Error("设备未授权或尚未就绪。");
    return link(list.computerId);
  }
  // On a controller, PAC App resolves the two IDs again under the active account before consent.
  if (
    args.length !== 4 ||
    flag !== "--computer" ||
    !computerId ||
    !computerPattern.test(computerId)
  )
    throw new Error(REMOTE_USAGE);
  await open(link(computerId));
  return "已提交打开请求，请在 PAC App 中确认。";
}
