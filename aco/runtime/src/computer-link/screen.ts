/**
 * computer-link, 屏幕与键鼠: what the runtime sends to `pac-node screen …` on a device and how
 * it reads the answer. No I/O here. The device decides everything (its switch, the system
 * permissions, whether its system can at all); this side only asks and explains a refusal.
 */
import {
  PAC_LOCAL_SCREEN_DEVICE,
  type PacLinkedDevice,
  type PacLinkedDeviceScreen,
} from "@t3tools/pac-contracts";

import { isScreenControllerKey } from "./screenController.ts";
import { jpegSize } from "./screenProtocol.ts";
import { isRecord, PacHttpError } from "../util.ts";

export const SCREEN_DEFAULT_WIDTH = 1280;
const SCREEN_MIN_WIDTH = 320;
const SCREEN_MAX_WIDTH = 4096;
export const SCREEN_MAX_ACTIONS = 50;
export const SCREEN_IMAGE_LIMIT = 12_000_000;

export type ScreenCommand = "info" | "snapshot" | "input" | "share" | "clipboard" | "windows";

/**
 * The command line for the device's login shell. The device's SSH server puts the path of its
 * own pac-node in PAC_NODE_BIN (the login PATH does not contain the App's private directory);
 * a pac-node from before this feature leaves it unset, and the command prints nothing.
 */
export function screenCommandLine(
  os: PacLinkedDevice["os"],
  command: ScreenCommand,
  args: readonly (string | number)[] = [],
  controllerKey?: string,
): string {
  const words = ["screen", command, ...args.map(String)].join(" ");
  const key = command === "share" && isScreenControllerKey(controllerKey) ? controllerKey : null;
  if (os === "windows") {
    // cmd.exe; the key is base64url, nothing in it is special there.
    return `${key ? `set "PAC_SCREEN_CONTROLLER_KEY=${key}" && ` : ""}"%PAC_NODE_BIN%" ${words}`;
  }
  return `test -x "$PAC_NODE_BIN" && exec ${key ? `env PAC_SCREEN_CONTROLLER_KEY=${key} ` : ""}"$PAC_NODE_BIN" ${words}`;
}

const integer = (value: unknown, name: string, min: number, max: number): number | undefined => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      PacHttpError.text`${name} 要是 ${min} 到 ${max} 的整数。`,
    );
  }
  return value;
};

export const screenDisplay = (value: unknown): number => integer(value, "display", 1, 16) ?? 1;

export const screenMaxWidth = (value: unknown): number | undefined =>
  integer(value, "maxWidth", SCREEN_MIN_WIDTH, SCREEN_MAX_WIDTH);

export interface ScreenRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** A rectangle in the pixels of the whole screenshot, rounded to whole pixels. */
export function screenRegion(value: unknown): ScreenRegion | undefined {
  if (value === undefined || value === null) return undefined;
  const invalid = () =>
    new PacHttpError(
      400,
      "invalid_argument",
      "region 要是 {x, y, width, height}：截图上的像素，x、y 不小于 0，宽高至少 1。",
    );
  if (!isRecord(value)) throw invalid();
  const [x, y, width, height] = [value.x, value.y, value.width, value.height].map((part) =>
    typeof part === "number" && Number.isFinite(part) ? Math.round(part) : Number.NaN,
  );
  if (
    x === undefined ||
    y === undefined ||
    width === undefined ||
    height === undefined ||
    !(x >= 0 && y >= 0 && width >= 1 && height >= 1) ||
    Math.max(x + width, y + height) > 65_536
  )
    throw invalid();
  return { x, y, width, height };
}

/** A window id as `pac-node screen windows` printed it; it goes into a command line. */
export function screenWindowId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const id = typeof value === "number" && Number.isInteger(value) ? String(value) : value;
  if (typeof id !== "string" || !/^[A-Za-z0-9_.:-]{1,64}$/u.test(id)) {
    throw new PacHttpError(400, "invalid_argument", "focus 要是 pac_link_windows 列出的窗口 id。");
  }
  return id;
}

/** The actions as the device will read them; it validates each one and answers what is wrong. */
export function screenActions(value: unknown): Record<string, unknown>[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new PacHttpError(400, "invalid_argument", "actions 要是至少有一步的数组。");
  }
  if (value.length > SCREEN_MAX_ACTIONS) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      `一次最多 ${SCREEN_MAX_ACTIONS} 步，分几次调用。`,
    );
  }
  return value.map((action, index) => {
    if (!isRecord(action) || typeof action.type !== "string") {
      throw new PacHttpError(
        400,
        "invalid_argument",
        PacHttpError.text`第 ${index + 1} 步要是带 type 的对象。`,
      );
    }
    if (action.type === "wait") integer(action.ms, "ms", 0, 5000);
    return action;
  });
}

const WHERE = "那台设备的 PAC「设置 · 这台设备」";

/** What the Agent is told when the device refuses: what is missing and who can change it. */
const refusal = (slug: string, reply: Record<string, unknown>): PacHttpError => {
  const code = String(reply.error);
  const message = typeof reply.message === "string" ? reply.message : "";
  switch (code) {
    case "screen_control_off":
      return new PacHttpError(
        403,
        code,
        `设备 ${slug} 未允许查看屏幕和操作键鼠。请用户在${WHERE}中打开对应开关，再尝试操作。不要绕过权限限制。`,
      );
    case "screen_recording_denied":
      return new PacHttpError(
        403,
        code,
        `设备 ${slug} 的 macOS 未授予后台截屏所需的屏幕录制许可，本次没有截取画面。可在${WHERE}里查看当前权限状态。`,
      );
    case "accessibility_denied":
      return new PacHttpError(
        403,
        code,
        `设备 ${slug} 的 macOS 未授予键鼠操作所需的辅助功能许可，本次没有发送输入。可在${WHERE}里查看当前权限状态。`,
      );
    case "unsupported":
      return new PacHttpError(
        400,
        code,
        PacHttpError.text`设备 ${slug} 不支持屏幕与键鼠（这个系统上还没有，或者设备上的 PAC 太旧，要更新）：${message}`,
      );
    case "desktop_unavailable":
      return new PacHttpError(
        409,
        code,
        `设备 ${slug} 的桌面不可用。先用 pac_link_screen_info 核对锁屏状态和权限，不要重放输入。`,
      );
    case "snapshot_required":
      return new PacHttpError(
        409,
        code,
        `设备 ${slug} 的显示器或分辨率已改变，输入未执行。请重新截取整屏。`,
      );
    case "partial_input": {
      const { completedActions: done, releaseIncomplete } = reply;
      const progress =
        typeof done === "number"
          ? `${done > 0 ? `前 ${done} 步已完成，` : ""}第 ${done + 1} 步可能只做了一部分，后面的没有执行。`
          : "已执行部分操作，后面的没有执行。";
      if (reply.reason === "user_active" && releaseIncomplete !== true) {
        return new PacHttpError(
          409,
          code,
          `有人动了设备 ${slug} 的键盘或鼠标，输入已停下。${progress}过一会儿重新截图核对，只做剩下的步骤，不要重复整组操作。再次遇到时问用户要不要继续。`,
        );
      }
      return new PacHttpError(
        409,
        code,
        `设备 ${slug} 的输入中断。${progress}` +
          (releaseIncomplete === true
            ? "有按键或鼠标按钮可能仍处于按下状态，请用户在原设备上确认已松开。"
            : "") +
          "停止操作，等用户确认后重新截图核对，不要重复整组操作。",
        releaseIncomplete === true ? { releaseIncomplete: true } : undefined,
      );
    }
    case "screen_busy":
      return new PacHttpError(
        409,
        code,
        `设备 ${slug} 正在执行另一组屏幕操作。等待结束后重新截图，不要重放操作。`,
      );
    case "user_active":
      return new PacHttpError(
        409,
        code,
        `有人正在设备 ${slug} 前用键盘或鼠标，这次的输入没有执行。停下来，过一会儿再截一张图看看，或者问用户要不要继续；不要连着重试。`,
      );
    case "screen_blank":
      return new PacHttpError(
        409,
        code,
        PacHttpError.text`设备 ${slug} 截到的画面只有一种颜色，没有返回：显示器睡着了、锁屏了，或者系统没让录屏。${message}`,
      );
    default:
      return new PacHttpError(400, code, message);
  }
};

const tail = (text: string): string => text.trim().split(/\r?\n/u).at(-1)?.slice(0, 300) ?? "";

const PNG_HEADER = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

function imageSize(format: unknown, bytes: Buffer) {
  if (format === "jpeg" && bytes.length >= 4 && bytes.readUInt16BE(bytes.length - 2) === 0xffd9)
    return jpegSize(bytes);
  if (
    format === "png" &&
    bytes.length >= 45 &&
    bytes.subarray(0, PNG_HEADER.length).equals(PNG_HEADER) &&
    bytes.subarray(-PNG_END.length).equals(PNG_END)
  ) {
    const width = bytes.readUInt32BE(16);
    const height = bytes.readUInt32BE(20);
    if (width && height) return { width, height };
  }
  return null;
}

/** With --out -, the helper sends only the image on stdout and its receipt on stderr. */
function withScreenImage(slug: string, receipt: Record<string, unknown>, bytes: Buffer) {
  if (receipt.snapshotError) return receipt;
  const nested = isRecord(receipt.snapshot) ? receipt.snapshot : undefined;
  const shot = nested ?? receipt;
  const size = imageSize(shot.format, bytes);
  if (
    !size ||
    shot.bytes !== bytes.length ||
    shot.data !== undefined ||
    shot.width !== size.width ||
    shot.height !== size.height
  ) {
    // A confirmed input with a damaged picture must never be replayed.
    if (nested) return { ...receipt, snapshotError: "invalid_image" };
    throw new PacHttpError(
      502,
      "screen_unavailable",
      PacHttpError.text`设备 ${slug} 返回的截图不完整。`,
    );
  }
  const image = { ...shot, data: bytes.toString("base64") };
  return nested ? { ...receipt, snapshot: image } : image;
}

/** The one JSON line `pac-node screen …` prints; a refusal or anything else becomes an error. */
export function parseScreenReply(
  slug: string,
  result: {
    code: number | null;
    stdout: string;
    stdoutBytes?: Buffer;
    stderr: string;
    timedOut: boolean;
    truncated?: boolean;
  },
): Record<string, unknown> {
  const bytes = result.stdoutBytes;
  let output = result.stdout;
  if (bytes) {
    // Refusals still go to stdout. Never parse an image, a partial response
    // or an unrelated stderr diagnostic as a successful screen receipt.
    output = "";
    if (!result.truncated && !result.timedOut) {
      if (result.code === 0) output = result.stderr;
      else if (result.code === 1 && bytes.length <= 65_536 && bytes[0] === 0x7b)
        output = bytes.toString("utf8");
    }
  }
  let reply: Record<string, unknown> | undefined;
  for (const line of output.trim().split(/\r?\n/u).toReversed()) {
    if (!line.startsWith("{")) continue;
    try {
      const value: unknown = JSON.parse(line);
      if (isRecord(value)) reply = value;
    } catch {
      // Not the result line.
    }
    break;
  }
  if (reply?.ok === true && result.code === 0 && !result.timedOut && !result.truncated) {
    const { ok: _ok, ...rest } = reply;
    return bytes ? withScreenImage(slug, rest, bytes) : rest;
  }
  if (reply && typeof reply.error === "string") {
    throw refusal(slug, reply);
  }
  const diagnostic = bytes ? "" : tail(result.stderr);
  if (result.timedOut || result.code === null || result.code === 255) {
    if (slug === PAC_LOCAL_SCREEN_DEVICE) {
      throw new PacHttpError(
        502,
        "device_unreachable",
        "本机屏幕服务无响应，请确认 PAC 正在运行。",
      );
    }
    throw new PacHttpError(
      502,
      "device_unreachable",
      PacHttpError.text`连不上设备 ${slug}：${diagnostic || "ssh 失败"}`,
    );
  }
  throw new PacHttpError(
    502,
    "screen_unavailable",
    `设备 ${slug} 上的 PAC 还没有这项屏幕与键鼠功能（请用户更新那台设备上的 PAC），或者没有按预期回答。${diagnostic}`.trim(),
  );
}

/** `screen info` as the device list shows it. */
export function screenSummary(info: Record<string, unknown>): PacLinkedDeviceScreen {
  const permissions = isRecord(info.permissions) ? info.permissions : {};
  const supported = info.supported === true;
  const enabled = info.enabled === true;
  const screenRecording = permissions.screenRecording === true;
  const accessibility = permissions.accessibility === true;
  return {
    supported,
    enabled,
    screenRecording,
    accessibility,
    canSnapshot: supported && enabled && screenRecording,
    canInput: supported && enabled && accessibility,
    ...(isRecord(info.share) && info.share.supported === false ? { canShare: false } : {}),
    ...(isRecord(info.share) && typeof info.share.direct === "boolean"
      ? { direct: info.share.direct }
      : {}),
    displays: Array.isArray(info.displays) ? info.displays.length : 0,
  };
}

/** What is still missing before the screen tools work, in words for the Agent to pass on. */
export function screenAdvice(
  slug: string,
  screen: PacLinkedDeviceScreen,
  platform?: unknown,
  desktopState?: unknown,
): string {
  if (!screen.supported) {
    return `设备 ${slug} 不支持屏幕与键鼠（这个系统上还没有，或者设备上的 PAC 太旧，要更新）。`;
  }
  if (!screen.enabled) return `设备 ${slug} 已关闭远程屏幕访问。用户可在${WHERE}里打开。`;
  if (screen.canSnapshot && screen.canInput) {
    if (platform === "darwin") {
      if (desktopState === "unavailable") return "请在这台 Mac 上登录原用户的桌面。";
      if (desktopState === "asleep" || desktopState === "locked") {
        const status = desktopState === "locked" ? "已锁屏" : "已熄屏";
        if (slug === PAC_LOCAL_SCREEN_DEVICE) return `这台 Mac ${status}。请用户在本机解锁。`;
        if (!screen.direct || screen.canShare === false)
          return `Mac ${status}，当前无法直连。请用户自行解锁，不要重试或索取密码。`;
        return `Mac ${status}。用户要求解锁或已授权本对话自动解锁时，调用 pac_link_screen_show 并设置 requestUnlock:true。直连控制端自动使用本对话的有效授权，无需再次询问。首次授权由用户在远控窗口完成，禁止在聊天或工具参数中接收密码。随后用 pac_link_screen_info 的 waitForUnlock 等待，确认 unlocked 后重新截取整屏。`;
      }
      if (desktopState === "unlocked") return "Mac 桌面已解锁。请重新截取整屏后操作。";
    }
    return "可以截屏和操作键鼠。";
  }
  if (platform === "windows") return "请在 Windows 上解锁桌面，并在已登录的会话运行 PAC。";
  const status = [
    screen.canSnapshot ? "可以截屏。" : "后台截屏缺少屏幕录制许可。",
    screen.canInput ? "可以操作键鼠。" : "键鼠操作缺少辅助功能许可。",
  ];
  return status.join("");
}
