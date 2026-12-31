/**
 * computer-link, the text side: what the control plane says about the account's devices turned
 * into ssh client files and the instruction files of a link folder. No I/O here.
 */
import type { PacDeviceDirectoryEntry, PacLinkedDevice } from "@t3tools/pac-contracts";

import { isRecord } from "../util.ts";
import { isNodeVersion } from "./nodeUpdate.ts";

export const SSH_FILES = {
  key: "pac_device_access",
  devices: "pac_devices.conf",
  knownHosts: "pac_known_hosts",
} as const;

export const INCLUDE_LINE = `Include ~/.ssh/${SSH_FILES.devices}`;
export const INSTRUCTION_FILES = ["CLAUDE.md", "AGENTS.md"] as const;
export const DEVICE_MARKER = ".pac-device.json";
export const PROJECT_MARKER = ".pac-link.json";

/** A device node of the account as `POST /api/runtime/device-access` lists it, validated. */
export interface LinkDevice {
  id: string;
  slug: string;
  name: string;
  os: PacLinkedDevice["os"];
  hostname: string;
  user: string | null;
  hostKey: string | null;
  controlEnabled: boolean;
  /** The device runs the pac-node its Pac App ships: it updates with the App, never from here. */
  appManaged: boolean | undefined;
  gateway?: boolean;
}

export interface LinkSnapshot {
  mode: "direct" | "gateway";
  cloudName: string | null;
  devices: LinkDevice[];
  /** The pac-node version the account publishes (control plane `node.version`). */
  latestNodeVersion: string | null;
}

const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const DEVICE_ID = /^[A-Za-z0-9_-]{1,64}$/u;
const SSH_USER = /^[A-Za-z0-9._-]{1,64}$/u;
const HOST_KEY = /^ssh-ed25519 [A-Za-z0-9+/]{43,}={0,2}$/u;

const oneLine = (value: unknown, fallback: string): string => {
  const text = typeof value === "string" ? value : "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f`]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return cleaned.slice(0, 80) || fallback;
};

const deviceOs = (value: unknown): PacLinkedDevice["os"] => {
  const os = typeof value === "string" ? value.toLowerCase() : "";
  if (os === "darwin" || os === "macos") return "darwin";
  if (os === "windows" || os === "win32") return "windows";
  return "linux";
};

/** `ssh-ed25519 AAAA…` without a comment, or null when it is not an ed25519 public key. */
export function publicKeyOf(text: string): string | null {
  const [type, body] = text.trim().split(/\s+/u);
  const key = `${type ?? ""} ${body ?? ""}`;
  return HOST_KEY.test(key) ? key : null;
}

/** Anything that would not be safe as an ssh `Host`, a folder name or a config value is dropped. */
export function parseSnapshot(body: unknown): LinkSnapshot {
  const value = isRecord(body) ? body : {};
  const cloud = isRecord(value.cloud) ? value.cloud : {};
  const mode = value.connectionMode === "gateway" ? "gateway" : "direct";
  const seen = new Set<string>();
  const devices = (Array.isArray(value.devices) ? value.devices : []).flatMap(
    (raw): LinkDevice[] => {
      if (!isRecord(raw)) return [];
      const { id, hostname } = raw;
      if (typeof id !== "string" || !DEVICE_ID.test(id)) return [];
      if (typeof hostname !== "string" || !HOSTNAME.test(hostname) || seen.has(hostname)) return [];
      if (
        mode === "gateway" &&
        (raw.transport !== "gateway" || raw.sshEnabled !== true || !/^tnd_[a-f0-9]{24}$/u.test(id))
      )
        return [];
      if (mode === "direct" && raw.transport === "gateway") return [];
      seen.add(hostname);
      const user =
        typeof raw.sshUser === "string" && SSH_USER.test(raw.sshUser) ? raw.sshUser : null;
      return [
        {
          id,
          ...(mode === "gateway" ? { gateway: true } : {}),
          slug: hostname,
          name: oneLine(raw.name, hostname),
          os: deviceOs(raw.os),
          hostname,
          user,
          hostKey: typeof raw.sshHostKey === "string" ? publicKeyOf(raw.sshHostKey) : null,
          controlEnabled: raw.sshEnabled === true,
          appManaged: typeof raw.app === "boolean" ? raw.app : undefined,
        },
      ];
    },
  );
  return {
    mode,
    cloudName: typeof cloud.hostname === "string" && cloud.hostname ? cloud.hostname : null,
    devices: devices.toSorted((a, b) => a.slug.localeCompare(b.slug)),
    latestNodeVersion:
      isRecord(value.node) && isNodeVersion(value.node.version) ? value.node.version : null,
  };
}

const reachable = (device: LinkDevice): device is LinkDevice & { user: string; hostKey: string } =>
  device.user !== null && device.hostKey !== null;

const MANAGED = "# PAC 自动生成（computer-link），会被覆盖，不要手改。\n";

export function deviceProxyCommand(device: LinkDevice, node: { bin: string; socks: string }) {
  return device.gateway
    ? `nc -U ~/.ssh/${device.id}.sock`
    : `${node.bin} proxy --socks ${node.socks} %h %p`;
}

/**
 * The ssh connection-sharing socket for one device, under ~/.ssh. Named by device id so a
 * connection is never shared with another device that later takes the same slug, and so the
 * remote screen session (which pins its own options) shares the one `screen info` opened.
 */
export function deviceControlName(device: Pick<LinkDevice, "id" | "gateway">): string {
  return `${device.gateway ? "pac-gw" : "pac-cm"}-${device.id}`;
}

export function renderSshConfig(
  devices: readonly LinkDevice[],
  node: { bin: string; socks: string },
): string {
  const blocks = devices
    .filter(reachable)
    .map((device) =>
      [
        `Host ${device.slug}`,
        `  HostName ${device.hostname}`,
        `  User ${device.user}`,
        `  HostKeyAlias pac-device-${device.id}`,
        `  UserKnownHostsFile ~/.ssh/${SSH_FILES.knownHosts}`,
        "  GlobalKnownHostsFile /dev/null",
        "  StrictHostKeyChecking yes",
        `  IdentityFile ~/.ssh/${SSH_FILES.key}`,
        "  IdentitiesOnly yes",
        `  ProxyCommand ${deviceProxyCommand(device, node)}`,
        "  ControlMaster auto",
        `  ControlPath ~/.ssh/${deviceControlName(device)}`,
        "  ControlPersist 10m",
        "  ServerAliveInterval 15",
        "  ServerAliveCountMax 3",
        "",
      ].join("\n"),
    );
  return [MANAGED, ...blocks].join("\n");
}

export function renderKnownHosts(devices: readonly LinkDevice[]): string {
  return devices
    .filter(reachable)
    .map((device) => `pac-device-${device.id} ${device.hostKey}\n`)
    .join("");
}

/** ~/.ssh/config with the Include as its first directive; everything already there is kept. */
export function withInclude(existing: string | null): string {
  if (existing === null || existing.trim() === "") return `${INCLUDE_LINE}\n`;
  const first = existing.split(/\r?\n/u).find((line) => line.trim() && !/^\s*#/u.test(line));
  const normalized = first
    ?.trim()
    .replace(/\s+/gu, " ")
    .replace(/^include[ =]/iu, "Include ");
  if (normalized === INCLUDE_LINE) return existing;
  return `${INCLUDE_LINE}\n\n${existing}`;
}

const OS_LABEL: Record<PacLinkedDevice["os"], string> = {
  darwin: "macOS",
  linux: "Linux",
  windows: "Windows",
};

const doubleQuote = (text: string): string => `"${text.replace(/(["\\$`])/gu, "\\$1")}"`;

/** A directory as a word of the device's shell: `~` stays outside the quotes so it still expands. */
export function remoteDirWord(path: string): string {
  if (/^[A-Za-z0-9_./~:-]+$/u.test(path)) return path;
  if (path.startsWith("~/")) return `~/${doubleQuote(path.slice(2))}`;
  return doubleQuote(path);
}

const singleQuote = (text: string): string => `'${text.replace(/'/gu, `'\\''`)}'`;

export function renderInstructions(input: {
  device: LinkDevice;
  cloudName: string | null;
  remotePath?: string;
}): string {
  const { device, cloudName, remotePath } = input;
  const cloud = cloudName ? `「${cloudName}」` : "";
  const user = device.user ? `，登录用户 ${device.user}` : "";
  const where = remotePath ? remoteDirWord(remotePath) : "<目录>";
  const example = `ssh ${device.slug} ${singleQuote(`cd ${where} && <命令>`)}`;
  const lines = [
    remotePath ? `# 项目目录：${remotePath}` : `# 目标设备：${device.name}`,
    "",
    remotePath
      ? `这个目录对应设备「${device.name}」（${OS_LABEL[device.os]}${user}）上的目录 \`${remotePath}\`。你运行在云电脑${cloud}上，这个项目的开发工作都在那台设备上进行，不在云电脑上。`
      : `这个目录对应用户的设备「${device.name}」（${OS_LABEL[device.os]}${user}）。你运行在云电脑${cloud}上，这里的开发工作都在那台设备上进行，不在云电脑上。`,
    "",
    `- 连接方式：\`ssh ${device.slug}\`（已配置免密登录，密钥和主机指纹由 PAC 管理）`,
    `- **读写代码、搜索与精确修改必须优先使用结构化工作区 MCP 工具**（\`pac_ws_read\`、\`pac_ws_read_many\`、\`pac_ws_edit\`、\`pac_ws_write\`、\`pac_ws_search\`、\`pac_ws_glob\`），避免在 shell 中手拼多层引号转义的 \`ssh ${device.slug} sed/cat/python/heredoc\` 来修改源码。路径写相对项目根目录的路径；项目外的文件写设备上的绝对路径（\`/…\`、\`~/…\`）。`,
    '- **批量加载与查近期改动快路径**：若当前环境将 MCP 工具延迟在 `ToolSearch` 后按需加载，首轮直接一次调用 `ToolSearch`（`select:mcp__t3-code__pac_ws_glob,mcp__t3-code__pac_ws_read,mcp__t3-code__pac_ws_read_many,mcp__t3-code__pac_ws_search,mcp__t3-code__pac_ws_edit,mcp__t3-code__pac_build_run`）把工作区工具一次加载齐；查项目最近改了什么时，先调一次 `pac_ws_glob`（传 `sortBy: "mtime"`，自动跳过 `.git`、`node_modules`、`dist`、`.cdp-profile` 等噪音目录并返回 `isGitRepo` 与修改时间），再用 `pac_ws_read_many` 批量读文件，不要用 `pac_build_run` 反复跑 `git` / `find` 试探。',
    "- **在设备上跑命令用 `pac_build_run`**（编译、测试、git、装依赖、诊断都算）：命令原样交给设备的 shell，不用再转义一层；连续操作用 `commands` 在同一设备一次执行，非 Windows 设备记住上一条命令 `cd` 到的目录，跑得久的命令自动转后台（用 `pac_build_status` 接着等、`pac_build_cancel` 终止），输出很长时只返回开头和结尾。",
    "- 先核对设备、系统、授权和目录。回执为 `outcome_unknown` 或连接中断时，有 jobId 就先用 `pac_build_status` 查结果，否则核对设备状态，勿盲目重跑。",
    `- 只有 \`pac_build_run\` 做不了的事（命令要交互输入、要用 ssh 自己的选项比如端口转发）才直接用 ssh，例如：\`${example}\``,
    `- 传文件用 \`scp\` 或 \`sftp\`，例如：\`scp ${device.slug}:<设备上的路径> <云电脑上的路径>\``,
    "- 不要在云电脑上创建或修改项目代码；这个目录只放这份说明和会话记录。",
    "- `pac_ws_*` / `pac_build_*` 没在工具清单里时，用 `pac_call` 调用；其它 MCP 工具和 Skill 在云电脑上照常使用。",
    "- ssh 连不上时，先告诉用户，不要改成在云电脑上继续。常见原因：设备离线、设备上的 PAC 没在运行，或设备上「允许云电脑控制这台设备」的开关没打开（在设备的 PAC「设置 · 这台设备」里）。",
  ];
  const commandFirst: Record<PacLinkedDevice["os"], string> = {
    darwin: "读写文件、跑程序、`open -a <应用>`、`osascript`",
    windows: "读写文件、跑程序、`start <程序>`、PowerShell",
    linux: "读写文件、跑程序、`xdg-open`",
  };
  if (device.os === "linux") {
    lines.push(
      "- 这台设备是 Linux：服务器没有屏幕；只有装了 PAC 的桌面（`pac_link_devices` 里它的 `screen.supported` 为真）才能用下面的屏幕工具。",
    );
  }
  lines.push(
    `- 要看这台设备的屏幕、操作图形界面的程序（点按钮、填表单、没有命令行的应用）时，用 PAC 的设备工具，设备名填 \`${device.slug}\`。已知设备时直接截图。工具未列出时用 \`pac_call\` 调用，例如 \`pac_call {name: "pac_link_screen_snapshot", arguments: {device: "${device.slug}"}}\`。常用的有：\`pac_link_screen_snapshot\` 截屏（加 \`region\` 只截一块，放大看小字），\`pac_link_screen_input\` 点击、输入文字、按快捷键，\`pac_link_windows\` 列出窗口或把一个窗口提到最前，\`pac_link_clipboard_read\` / \`pac_link_clipboard_write\` 读写剪贴板，\`pac_link_screen_show\` 把这台设备的实时画面（或只一个窗口，比如 \`window: "ios-simulator"\`、\`"android-emulator"\`）拉到用户的对话右侧栏，编译运行好要给用户看时用。坐标按整屏像素计算。把无需中途判断的步骤合在一次输入里，加 \`snapshot: true\` 返回操作后的整屏，直接用它核对并继续。遇到 \`outcome_unknown\`、\`partial_input\` 或 \`snapshot_after_input_failed\` 时不要重放输入。`,
    `- 遇到系统授权弹窗或需要用户接手时，先用 pac_link_screen_show({device: "${device.slug}"}) 请求在当前对话右侧栏展示整屏，再用 pac_link_screen_snapshot 核对弹窗。仅在用户已明确授权该操作时用 pac_link_screen_input 代点并复核结果，否则让用户接手。身份验证由用户完成。shown=true 只表示请求已受理，侧栏没出现时说明如何手动打开远控或具体障碍。`,
    ...(device.os === "darwin"
      ? [
          `- Mac 桌面不可用时先用 pac_link_screen_info 核对。状态为 locked 或 asleep，且用户要求解锁或已授权本对话自动解锁时，用 pac_link_screen_show({device: "${device.slug}", requestUnlock: true}) 展示整屏。已授权时直接请求，不再询问用户。首次在直连窗口输入并选择是否授权。密码不得进入聊天、工具或剪贴板。用 pac_link_screen_info({device: "${device.slug}", waitForUnlock: true}) 等待一次，只有确认 unlocked 后才重新截取整屏并继续。未确认时停止，不要重试。`,
        ]
      : []),
    `- 能用一条 ssh 命令做到的事（${commandFirst[device.os]}）就用命令，不要用截屏和点击。鼠标和键盘是和坐在那台电脑前的用户共用的。`,
    "- `pac_link_screen_input` 回 `user_active` 时，是有人正在那台设备前用键盘或鼠标，这次的输入没有执行：停下来，过一会儿再截一张图看看，或者问用户要不要继续；不要连着重试。",
    "- 屏幕工具说开关没打开或缺系统许可时（`pac_link_screen_info` 能看到缺什么），把它的话转告用户，由用户在设备上打开；不要改用别的办法截屏或发键鼠事件。",
    "- 屏幕工具回「turned off in the PAC tool settings」时，是用户在「设置 · 硬件 · 远控电脑」里关掉了远控：告诉用户，不要改用别的办法。",
    "- 设备上的 PAC 要更新时用 `pac_link_app_update`；Linux 服务器上没有 App 的无界面安装用 `pac_link_node_update`。",
  );
  if (remotePath) {
    lines.push(
      "",
      `## 只在 \`${remotePath}\` 里工作`,
      "",
      `用户选的是这个项目目录。以后在这里做的所有事情，都必须在设备上的 \`${remotePath}\` 里完成：`,
      "",
      `- \`pac_build_run\` 默认就从这个目录开始；直接用 ssh 时每条命令都先 \`cd ${where}\` 再做事。不要在设备的主目录或别的目录里直接运行命令。`,
      "- 用户说「做一个功能」「新建一个页面/脚本/文件」「改一下」时，默认就是在这个项目里做：新代码、新文件、新文件夹都放进这个目录，不要另开一个项目或目录。",
      "- 装依赖、跑测试、启动服务、执行 git 都在这个目录里进行；用 `scp`/`sftp` 往设备传文件时，目标路径也在这个目录下。",
      "- 不要在这个目录外面新建或修改文件（主目录、桌面、别的项目都算）。确实需要动外面的东西（全局安装、改系统设置、碰别的项目）时，先告诉用户要做什么，用户同意了再做。",
      "- 做完后告诉用户改了这个目录里的哪些文件。",
    );
  }
  if (!remotePath) {
    lines.push(
      "- 这里是整台设备，没有指定项目目录。要做具体的项目时，先问用户在设备上的哪个目录里做，或者请用户在 PAC 里把那个目录加成项目，再到那个项目里开始。",
      `- 没有绑定项目目录时，\`pac_ws_*\` 和 \`pac_build_run\` 都要带 \`device: "${device.slug}"\`，路径写设备上的绝对路径；\`pac_build_run\` 不给 \`cwd\` 时从主目录开始。`,
    );
  }
  if (!reachable(device) || !device.controlEnabled) {
    lines.push(
      "",
      "当前状态：这台设备还没有打开「允许云电脑控制这台设备」，ssh 暂时连不上。请用户在设备上打开后再继续。",
    );
  }
  return `${lines.join("\n")}\n`;
}

export function renderUnlinkedInstructions(input: {
  slug: string;
  name: string;
  remotePath?: string;
}): string {
  const target = input.remotePath
    ? `设备「${input.name}」上的目录 \`${input.remotePath}\``
    : `用户的设备「${input.name}」`;
  return [
    `# 设备已断开：${input.name}`,
    "",
    `这个目录原来对应${target}（\`ssh ${input.slug}\`）。这台设备现在连不上：它已经从账户里移除，或者云电脑切换到了 PAC 通道模式且未获设备授权。`,
    "",
    "- 告诉用户这台设备连不上了，不要改成在云电脑上继续这里的工作。",
    "- 设备重新连上后，这份说明会自动恢复。",
    "",
  ].join("\n");
}

/** Accepts `/…`, `~`, `~/…` and Windows drive paths; refuses anything with a control character. */
export function isRemotePath(path: unknown): path is string {
  if (typeof path !== "string" || path.length === 0 || path.length > 1024) return false;
  if (/[\u0000-\u001f\u007f]/u.test(path)) return false;
  return path === "~" || /^(?:\/|~\/|[A-Za-z]:[\\/])/u.test(path);
}

/** One path segment for the link folder, from the given name or the last segment of the path. */
export function projectFolderName(remotePath: string, name?: string): string | null {
  const source = name?.trim() || remotePath.split(/[\\/]/u).findLast((part) => part.length > 0);
  const base = !source || source === "~" ? "home" : source;
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f/\\:]+/gu, "-")
    .replace(/\s+/gu, " ")
    .replace(/^[.\s-]+/u, "")
    .trim()
    .slice(0, 80)
    .trim();
  return cleaned.length > 0 ? cleaned : null;
}

/** The last segment of a device path, or null when it has none (`/`, `~`, `C:\\`). */
export function remoteFileName(path: string): string | null {
  const name = path.split(/[\\/]/u).at(-1) ?? "";
  return name === "" || name === "." || name === ".." || name === "~" || /^[A-Za-z]:$/u.test(name)
    ? null
    : name;
}

/** The n-th name for a file that already exists: `a.txt`, `a (2).txt`, `a (3).txt`; `.env (2)`. */
export function numberedPath(path: string, copy: number): string {
  if (copy <= 1) return path;
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const name = path.slice(cut);
  const dot = name.lastIndexOf(".");
  return dot > 0
    ? `${path.slice(0, cut)}${name.slice(0, dot)} (${copy})${name.slice(dot)}`
    : `${path} (${copy})`;
}

/** `attachment` with an ASCII fallback name and the real one in RFC 5987 form. */
export function contentDisposition(name: string): string {
  const fallback = name.replace(/[^\x20-\x7e]|["\\%;]/gu, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`;
}

/** A path as one quoted word of an sftp batch line (sftp does not glob inside quotes). */
export const sftpWord = (path: string): string => `"${path.replace(/(["\\])/gu, "\\$1")}"`;

/** sftp starts in the login directory and has no `~`: `~/x` becomes the relative `x`. */
export const sftpPath = (path: string): string =>
  path === "~" ? "." : path.startsWith("~/") ? path.slice(2) || "." : path;

export interface SftpEntry {
  name: string;
  type: "directory" | "file" | "link";
  size: number;
}

const LS_LINE = /^([-dlbcpsD])\S{9,10}\s+\S+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+\S+\s(.*)$/u;
const PWD_PREFIX = "Remote working directory: ";

/** Reads the output of an sftp batch of `pwd` and `ls -lan`. */
export function parseSftpListing(stdout: string): { path: string | null; entries: SftpEntry[] } {
  let path: string | null = null;
  const entries: SftpEntry[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith("sftp> ")) continue;
    if (line.startsWith(PWD_PREFIX)) {
      path = line.slice(PWD_PREFIX.length);
      continue;
    }
    const match = LS_LINE.exec(line);
    if (!match) continue;
    const name = match[3]!;
    if (name === "." || name === "..") continue;
    const type = match[1] === "d" ? "directory" : match[1] === "l" ? "link" : "file";
    entries.push({ name, type, size: Number(match[2]) });
  }
  return { path, entries };
}

export const BROWSE_LIMIT = 1000;

const joinRemote = (dir: string, name: string): string =>
  dir.endsWith("/") ? `${dir}${name}` : `${dir}/${name}`;

export function remoteParent(path: string): string | null {
  const trimmed = path.length > 1 ? path.replace(/\/+$/u, "") : path;
  if (trimmed === "/" || trimmed === "" || /^\/?[A-Za-z]:$/u.test(trimmed)) return null;
  const cut = trimmed.lastIndexOf("/");
  if (cut < 0) return null;
  return cut === 0 ? "/" : trimmed.slice(0, cut);
}

/** Directories first (a symlink counts as one: sftp does not say where it points), then by name. */
export function directoryEntries(path: string, entries: readonly SftpEntry[]) {
  const rank = (entry: SftpEntry) => (entry.type === "file" ? 1 : 0);
  return entries
    .toSorted((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
    .slice(0, BROWSE_LIMIT)
    .map((entry): PacDeviceDirectoryEntry => ({
      name: entry.name,
      path: joinRemote(path, entry.name),
      kind: entry.type === "file" ? "file" : "directory",
    }));
}

const BLOCK_BEGIN =
  "<!-- PAC:BEGIN 这一段由 PAC 自动生成并更新，不要改；要补充的规则写在这一段外面 -->";
const BLOCK_END = "<!-- PAC:END -->";
const BLOCK_BEGIN_PREFIX = "<!-- PAC:BEGIN";
/** The headings a whole-file instruction file of an earlier Pac version starts with. */
const LEGACY_HEADING = /^# (?:项目目录|目标设备|设备已断开)：/u;

/**
 * An instruction file with `generated` as Pac's block: text outside the block (rules the user or
 * the Agent added) is kept. A file without the block gets it on top, except a whole file an
 * earlier Pac version wrote, which is replaced.
 */
export function withManagedBlock(existing: string | null, generated: string): string {
  const block = `${BLOCK_BEGIN}\n${generated.trimEnd()}\n${BLOCK_END}\n`;
  const rest = withoutManagedBlock(existing);
  if (rest === null) return block;
  return `${block}\n${rest}`;
}

/** The text of an instruction file outside Pac's block, or null when there is none. */
export function withoutManagedBlock(existing: string | null): string | null {
  if (existing === null) return null;
  const begin = existing.indexOf(BLOCK_BEGIN_PREFIX);
  const end = existing.indexOf(BLOCK_END);
  let rest: string;
  if (begin >= 0 && end > begin) {
    rest = existing.slice(0, begin) + existing.slice(end + BLOCK_END.length);
  } else if (LEGACY_HEADING.test(existing.trimStart())) {
    return null;
  } else {
    rest = existing;
  }
  const trimmed = rest.replace(/^\s+/u, "").trimEnd();
  return trimmed.length > 0 ? `${trimmed}\n` : null;
}

export function renderCloudPrimaryInstructions(input: {
  cloudName: string | null;
  targets: readonly {
    id: string;
    deviceSlug: string;
    os: PacLinkedDevice["os"];
    roles: readonly string[];
    presets?: readonly { name: string; command: string }[];
  }[];
}): string {
  const cloud = input.cloudName ? `「${input.cloudName}」` : "";
  const targetLines = input.targets.map((t) => {
    const presets = t.presets?.length
      ? `；预设：${t.presets.map((p) => `\`${p.name}\``).join("、")}`
      : "";
    return `- \`${t.id}\`（设备 \`${t.deviceSlug}\`，${OS_LABEL[t.os]}，角色：${t.roles.join("/")}）${presets}`;
  });
  return [
    "# 云电脑主存 + 多设备协同编译模式（cloud-primary）",
    "",
    `本项目源码主存在云电脑${cloud}当前目录：`,
    "- 日常读代码、搜代码、改代码、执行 Git 全部在云电脑本地使用原生工具完成，不要手动 `scp` 零散文件。",
    "- 需要目标设备编译、签名或真机测试时，直接调用 `pac_build_run`（可传 `targets` 并发多设备构建）或 `pac_target_sync`；系统会自动增量同步改动并把远端报错路径重写回当前云电脑相对路径。",
    "",
    "已绑定的目标设备：",
    ...targetLines,
    "",
  ].join("\n");
}
