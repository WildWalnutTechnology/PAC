/**
 * computer-link, 让设备上的 PAC App 自己更新 (pac-node/docs/screen-protocol-v2.md 9): the cloud
 * computer only asks (`pac-node app-update request`) and watches `app-update status`; the App
 * decides when to install and restart.
 */
import type { PacAppUpdateResult, PacAppUpdateStatus, PacProgress } from "@t3tools/pac-contracts";

import { isRecord, PacHttpError } from "../util.ts";

export const APP_UPDATE_POLL_MS = 3_000;
/** From the request on, however long each status call takes. */
export const APP_UPDATE_WAIT_MS = 10 * 60_000;
const STATUS_TIMEOUT_MS = 15_000;
/** How long an App that never writes a status gets before it counts as one that cannot update. */
const UNANSWERED_MS = 60_000;

const STATES: readonly PacAppUpdateStatus["state"][] = [
  "idle",
  "checking",
  "downloading",
  "ready",
  "installing",
  "current",
  "failed",
];

interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const lastJson = (stdout: string): Record<string, unknown> | null => {
  const line = stdout
    .trim()
    .split(/\r?\n/u)
    .findLast((candidate) => candidate.startsWith("{"));
  if (!line) return null;
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
};

const text = (value: unknown): string | null =>
  typeof value === "string" && value ? value.slice(0, 300) : null;

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function appUpdateStatus(value: Record<string, unknown>): PacAppUpdateStatus | null {
  const state = STATES.find((candidate) => candidate === value.state);
  if (!state) return null;
  const transferred = count(value.transferred);
  const total = count(value.total);
  const bytesPerSecond = count(value.bytesPerSecond);
  const percent = count(value.percent);
  return {
    id: text(value.id),
    state,
    version: text(value.version),
    error: text(value.error),
    at: text(value.at),
    ...(transferred !== undefined ? { transferred } : {}),
    ...(total ? { total } : {}),
    ...(bytesPerSecond !== undefined ? { bytesPerSecond } : {}),
    ...(percent !== undefined ? { percent: Math.min(100, percent) } : {}),
  };
}

const unreachable = (result: CommandResult) =>
  result.timedOut || result.code === null || result.code === 255;

export interface AppUpdateSteps {
  request(): Promise<CommandResult>;
  status(timeoutMs: number): Promise<CommandResult>;
  now(): number;
  sleep(ms: number): Promise<void>;
  onProgress?: (progress: PacProgress, version: string | null) => void;
}

function progressForAppStatus(status: PacAppUpdateStatus): PacProgress | null {
  switch (status.state) {
    case "checking":
      return { phase: "preparing" };
    case "downloading":
      return {
        phase: "downloading",
        ...(status.transferred !== undefined ? { transferred: status.transferred } : {}),
        ...(status.total ? { total: status.total } : {}),
        ...(status.bytesPerSecond !== undefined ? { bytesPerSecond: status.bytesPerSecond } : {}),
        ...(status.percent !== undefined ? { percent: status.percent } : {}),
      };
    case "ready":
      return { phase: "ready" };
    case "installing":
      return { phase: "installing" };
    default:
      return null;
  }
}

/**
 * Asks the App to update, then polls its status. The App restarts while it installs: the ssh
 * connection drops and comes back, and the status after that tells how it went.
 */
export async function runAppUpdate(
  { slug, os }: { slug: string; os: string },
  steps: AppUpdateSteps,
): Promise<PacAppUpdateResult> {
  const result = (state: PacAppUpdateResult["state"], version: string | null, message: string) => ({
    device: slug,
    state,
    version,
    message,
  });
  const asked = await steps.request();
  if (unreachable(asked)) {
    throw new PacHttpError(
      502,
      "device_unreachable",
      PacHttpError.text`连不上设备 ${slug}：${asked.stderr.trim().split(/\r?\n/u).at(-1)?.slice(0, 300) || "ssh 失败"}`,
    );
  }
  const reply = lastJson(asked.stdout);
  if (!reply) {
    return result(
      "unsupported",
      null,
      `设备 ${slug} 上的 PAC 太旧，还不能由云电脑叫它更新：请用户先在那台设备上打开 PAC，手动检查并安装更新。`,
    );
  }
  if (reply.ok === false) {
    if (reply.code === "not_app_managed") {
      return result(
        "unsupported",
        null,
        os === "linux"
          ? `设备 ${slug} 上运行的是独立的 Linux 节点，可用 pac_link_node_update 更新。`
          : `设备 ${slug} 运行的是旧版独立节点。请在这台设备上安装 PAC，以后通过它更新。`,
      );
    }
    return result(
      "failed",
      null,
      `设备 ${slug} 没有接受更新请求：${text(reply.error) ?? text(reply.code) ?? "原因不明"}`,
    );
  }
  const id = text(reply.id);
  if (!id) {
    return result(
      "failed",
      null,
      `设备 ${slug} 接受了更新请求但没有返回请求编号，无法安全追踪更新状态。`,
    );
  }
  steps.onProgress?.({ phase: "preparing" }, null);
  let installing = false;
  let lost = false;
  let last: PacAppUpdateStatus | null = null;
  let unansweredSince: number | null = null;
  const askedAt = steps.now();
  const deadline = askedAt + APP_UPDATE_WAIT_MS;
  while (deadline - steps.now() > APP_UPDATE_POLL_MS) {
    await steps.sleep(APP_UPDATE_POLL_MS);
    const left = deadline - steps.now();
    const answer = await steps.status(Math.min(STATUS_TIMEOUT_MS, left)).catch(() => null);
    if (!answer || unreachable(answer)) {
      if (last !== null) {
        lost = true;
        if (installing || last.state === "ready" || last.state === "installing") {
          steps.onProgress?.({ phase: "restarting" }, last.version);
        }
      }
      unansweredSince = null;
      continue;
    }
    const value = lastJson(answer.stdout);
    const status = value ? appUpdateStatus(value) : null;
    const matched = status && status.id === id ? status : null;
    if (!matched) {
      if (last === null && (value?.state === "none" || status !== null)) {
        const now = steps.now();
        if (unansweredSince === null) unansweredSince = now;
        if (now - unansweredSince >= UNANSWERED_MS) {
          return result(
            "unsupported",
            null,
            `设备 ${slug} 上的 PAC 连续一分钟尚未确认更新请求，可能版本过旧或未在运行：请用户确认那台设备上的 PAC 正在运行，或先手动更新一次。`,
          );
        }
      } else {
        unansweredSince = null;
      }
      continue;
    }
    unansweredSince = null;
    const before = last;
    last = matched;
    if (matched.state === "installing") installing = true;
    const progress = progressForAppStatus(matched);
    if (progress) steps.onProgress?.(progress, matched.version);
    if (matched.state === "failed") {
      return result(
        "failed",
        matched.version,
        `设备 ${slug} 上的 PAC 没有更新成功：${matched.error ?? "原因不明"}。它还在用原来的版本。`,
      );
    }
    if (matched.state === "current") {
      // Installing can fall between two polls; the dropped connection is the restart then.
      const restarted = installing || (lost && before !== null && before.state !== "current");
      return restarted
        ? result(
            "updated",
            matched.version,
            `设备 ${slug} 上的 PAC 已更新${matched.version ? `到 ${matched.version}` : ""}并重新启动。`,
          )
        : result(
            "current",
            matched.version,
            `设备 ${slug} 上的 PAC 已经是最新版本${matched.version ? ` ${matched.version}` : ""}，不用更新。`,
          );
    }
  }
  if (last?.state === "ready") {
    return result(
      "pending",
      last.version,
      `设备 ${slug} 上的 PAC 已下载好新版本${last.version ? ` ${last.version}` : ""}，会在那台设备上没有远控会话、也没有人在操作时自己安装并重启。`,
    );
  }
  if (installing) {
    return result(
      "pending",
      last?.version ?? null,
      `设备 ${slug} 上的 PAC 正在安装新版本并重启，十分钟内还没有回来报告结果；过几分钟用 pac_link_devices 看它的版本。`,
    );
  }
  return result(
    "pending",
    last?.version ?? null,
    `设备 ${slug} 上的 PAC 十分钟内还没有更新完${last ? `（现在：${last.state}）` : ""}，它会在后台继续；过一会儿再查。`,
  );
}
