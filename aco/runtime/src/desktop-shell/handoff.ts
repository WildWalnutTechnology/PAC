import {
  isExternalDesktopOwner,
  type ComputerControlRequest,
  type DesktopSpace,
} from "@t3tools/pac-contracts";

import type { DesktopControl } from "../computer/control.ts";
import type { PacT3Access } from "../module.ts";
import { isRecord, PacHttpError, readBoundedJson } from "../util.ts";
import type { DesktopShellService } from "./service.ts";

type Release = Extract<ComputerControlRequest, { action: "release" }>;

export function controlChanged(): never {
  throw new PacHttpError(409, "control_changed", "桌面任务或控制权已变更，请刷新后重试。");
}

export async function readControlRequest(request: Request, url: URL) {
  const body = await readBoundedJson(request, 12_288);
  if (!isRecord(body))
    throw new PacHttpError(400, "invalid_argument", "Expected a control request.");
  const viewerId = body.viewerId ?? url.searchParams.get("viewerId");
  if (typeof viewerId !== "string" || !/^[\w.-]{1,80}$/.test(viewerId)) {
    throw new PacHttpError(400, "invalid_argument", "viewerId is required.");
  }
  for (const field of ["expectedGeneration", "taskGeneration"]) {
    const value = body[field];
    if (
      value !== undefined &&
      (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    ) {
      throw new PacHttpError(400, "invalid_argument", PacHttpError.text`Invalid ${field}.`);
    }
  }
  if (
    typeof body.action !== "string" ||
    !["take", "request", "release"].includes(body.action) ||
    (body.desktopId !== undefined &&
      (typeof body.desktopId !== "string" || !body.desktopId.trim())) ||
    (body.resume !== undefined && typeof body.resume !== "boolean") ||
    ((body.completedStep !== undefined || body.note !== undefined) &&
      body.decision === undefined) ||
    (body.decision !== undefined &&
      (body.action !== "release" ||
        body.expectedGeneration === undefined ||
        typeof body.decision !== "string" ||
        !["continue", "draft", "end"].includes(body.decision)))
  ) {
    throw new PacHttpError(400, "invalid_argument", "Invalid control action.");
  }
  for (const [field, limit] of Object.entries({
    label: 60,
    connectionId: 100,
    completedStep: 240,
    note: 1000,
  })) {
    const value = body[field];
    if (value !== undefined && (typeof value !== "string" || value.length > limit)) {
      throw new PacHttpError(400, "invalid_argument", PacHttpError.text`Invalid ${field}.`);
    }
  }
  return {
    request: { ...body, viewerId } as ComputerControlRequest & { resume?: boolean },
    desktopId: typeof body.desktopId === "string" ? body.desktopId : undefined,
  };
}

export async function interruptDesktopTask(t3: PacT3Access | undefined, threadId: string) {
  if (!t3?.interruptThread) {
    throw new PacHttpError(503, "stop_unavailable", "暂时无法请求停止，请在任务对话中确认。");
  }
  try {
    await t3.interruptThread(threadId);
  } catch {
    throw new PacHttpError(502, "stop_unconfirmed", "尚未确认停止请求，请在任务对话中核对。");
  }
}

/** Both the Space capsule and computer window hand back to the server-bound task only. */
export async function handBackSpace(
  shell: DesktopShellService,
  spaceId: string,
  request: Release & { resume?: boolean },
  control: DesktopControl | undefined,
  t3: PacT3Access | undefined,
): Promise<DesktopSpace> {
  const agent = shell.assertControlGeneration(spaceId, request.taskGeneration);
  const { viewerId, decision } = request;
  if (agent.status === "waiting-input" && !decision) controlChanged();
  const verify = () => {
    shell.assertControlGeneration(spaceId, agent.generation);
    if (
      (agent.status !== "waiting-input" && agent.takeoverBy?.viewerId !== viewerId) ||
      (control?.controller && control.controller !== viewerId) ||
      (request.expectedGeneration !== undefined &&
        control?.generation !== request.expectedGeneration)
    )
      controlChanged();
    if (control?.state().waiting.length) {
      throw new PacHttpError(
        409,
        "viewer_waiting",
        "另一台设备正在等待接管，请先在电脑窗口移交控制权。",
      );
    }
  };
  verify();
  // External clients resume by making another tool call. They have no active workspace run to interrupt
  // or chat to receive a handback message. Keep decisions local to the guarded Space.
  const external = isExternalDesktopOwner(agent.threadId);
  const threadId = external ? undefined : agent.threadId;
  if (external && (request.note || request.completedStep)) {
    throw new PacHttpError(
      400,
      "invalid_argument",
      "External clients cannot receive handback notes.",
    );
  }
  const resume = decision === "continue" || (decision === undefined && request.resume !== false);
  if (decision && !external && (!threadId || (resume && !t3?.sendThreadMessage))) {
    throw new PacHttpError(503, "handoff_unavailable", "无法确认原任务，请在任务对话中核对。");
  }
  if (
    threadId &&
    agent.status !== "waiting-input" &&
    (decision === "draft" || decision === "end")
  ) {
    await interruptDesktopTask(t3, threadId);
    verify();
  }
  const draft = shell.draft(spaceId);
  const version = shell.changedVersion(spaceId);
  const completedStep = request.completedStep?.trim() || draft?.completedStep;
  const note = request.note?.trim() || draft?.note;
  const updated = shell.setSpaceControl(spaceId, {
    action: "release",
    viewerId,
    expectedGeneration: agent.generation,
    ...(decision ? { decision } : {}),
    ...(completedStep ? { completedStep } : {}),
    ...(note ? { note } : {}),
  });
  if (control?.controller === viewerId) control.release(viewerId);
  else if (agent.status === "waiting-input") control?.invalidateView();
  if (resume && threadId && t3?.sendThreadMessage) {
    const message = [
      "我已交还桌面控制权。",
      ...(completedStep ? [`我已完成的步骤：${completedStep}`] : []),
      ...(note ? [`交接备注：${note}`] : []),
      ...(version ? [`当前应用报告的文档版本已从 ${version.from} 变为 ${version.to}。`] : []),
      "请先重新截图或读取当前应用的最新版本，核对已完成的步骤。不要重复操作，继续原委托。",
      `需要回到这个桌面时，请使用 pac_desktop_claim(spaceId=${JSON.stringify(spaceId)})。`,
    ].join("\n");
    try {
      await t3.sendThreadMessage(threadId, message);
    } catch {
      throw new PacHttpError(
        502,
        "resume_unconfirmed",
        "控制权已归还，尚未确认 Agent 收到说明。请在任务对话中核对。",
      );
    }
  }
  return shell.space(spaceId) ?? updated;
}
