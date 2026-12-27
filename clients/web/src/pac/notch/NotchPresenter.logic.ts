// Adapted from pingdotgg/t3code#46101 (MIT, see t3/LICENSE).
import type { ServerProviderUsageLimits } from "@t3tools/contracts";
import {
  resolveThreadConnectionStatus,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { DesktopNotchThread, DesktopNotchTone } from "@t3tools/pac-bridge";
import {
  resolveThreadListRowStatus,
  type ThreadListRowStatusInput,
} from "@t3tools/client-runtime/state/thread-status";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import {
  approvalTextParts,
  type ThreadPendingApproval,
} from "@t3tools/client-runtime/state/thread-requests";
import { msg } from "gt-react";
import { isPacliProvider, PACLI_INSTANCE_ID } from "../pacli.logic";
import { resolvePacThreadStatus } from "../shell/workspaceSidebar.logic";

export const NOTCH_MAX_THREADS = 5;
const NOTCH_TEXT_MAX_LENGTH = 200;

// What needs the user leads, then what finished, then what is still going.
const NOTCH_TONE_RANK: Record<DesktopNotchTone, number> = {
  approval: 0,
  input: 1,
  guest: 2,
  failed: 3,
  plan: 4,
  done: 5,
  working: 6,
};

export type NotchThreadShell = Pick<
  EnvironmentThreadShell,
  | "providerInstanceId"
  | "environmentId"
  | "id"
  | "title"
  | "updatedAt"
  | "archivedAt"
  | "interactionMode"
  | "hasActionableProposedPlan"
> &
  ThreadListRowStatusInput;

function notchStatus(thread: NotchThreadShell): { tone: DesktopNotchTone; label: string } | null {
  if (resolveThreadConnectionStatus(thread)) return null;
  switch (resolveThreadListRowStatus(thread)) {
    case "approval":
      return { tone: "approval", label: msg("Pending Approval") };
    case "input":
      return { tone: "input", label: msg("Awaiting Input") };
    case "request":
      return { tone: "guest", label: msg("Guest Request") };
    case "preparing":
      return { tone: "working", label: msg("Connecting") };
    case "working":
      return { tone: "working", label: msg("Working") };
    case "waiting":
      if (thread.blockedOnThreadWait) return null;
  }
  if (hasUnseenRunFailure(thread)) return { tone: "failed", label: msg("Failed") };
  switch (resolvePacThreadStatus(thread)) {
    case "plan":
      return { tone: "plan", label: msg("Plan Ready") };
    case "done":
      return { tone: "done", label: msg("Completed") };
    case "background":
      return { tone: "working", label: msg("Background work") };
    default:
      return null;
  }
}

export interface NotchThreadInput {
  readonly thread: NotchThreadShell;
  readonly lastVisitedAt: string | undefined;
  readonly project: string | null;
}

export function buildNotchThreads(
  inputs: ReadonlyArray<NotchThreadInput>,
  translate: (label: string) => string,
  driverFor?: (
    environmentId: NotchThreadShell["environmentId"],
    instanceId: NotchThreadShell["providerInstanceId"],
  ) => string | undefined,
  island = false,
): { readonly threads: ReadonlyArray<DesktopNotchThread>; readonly moreCount: number } {
  const entries: Array<{ readonly thread: DesktopNotchThread; readonly updatedAt: string }> = [];
  for (const { thread, lastVisitedAt, project } of inputs) {
    if (thread.archivedAt !== null) continue;
    const pill = notchStatus({ ...thread, lastVisitedAt });
    if (pill === null) continue;
    if (island && !["approval", "input", "working"].includes(pill.tone)) continue;
    const instanceId = thread.runtime?.providerInstanceId ?? thread.providerInstanceId;
    const driver = driverFor?.(thread.environmentId, instanceId) ?? instanceId;
    entries.push({
      updatedAt: thread.updatedAt,
      thread: {
        environmentId: thread.environmentId,
        threadId: thread.id,
        provider: isPacliProvider({ instanceId, driver }) ? PACLI_INSTANCE_ID : artwork(driver),
        agentKey: agentKey(thread.environmentId, instanceId),
        title: thread.title.slice(0, NOTCH_TEXT_MAX_LENGTH),
        project: project?.slice(0, NOTCH_TEXT_MAX_LENGTH) ?? null,
        tone: pill.tone,
        label: translate(pill.label),
      },
    });
  }
  const limit = island ? 100 : NOTCH_MAX_THREADS;
  entries.sort(
    (a, b) =>
      NOTCH_TONE_RANK[a.thread.tone] - NOTCH_TONE_RANK[b.thread.tone] ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
  return {
    threads: entries.slice(0, limit).map((entry) => entry.thread),
    moreCount: Math.max(0, entries.length - limit),
  };
}

// Only offer a one-time decision when the entire request can be reviewed in the HUD.
// Custom choices, extra warnings and long or ambiguous text stay in the full thread.
export function notchApproval(approval: ThreadPendingApproval | undefined, canOperate: boolean) {
  if (
    !canOperate ||
    !approval?.detail?.trim() ||
    approval.responseCapability !== "live" ||
    approval.pushHooks ||
    approval.fullAccessOverride ||
    approval.options !== undefined
  )
    return;
  const detail = [approval.appName, approval.detail, approval.reason].filter(Boolean).join("\n");
  if (detail.length > 500 || approvalTextParts(detail).parts.some((part) => part.named)) return;
  return { requestId: approval.requestId, detail };
}

export const agentKey = (environment: string, instance: string) =>
  JSON.stringify([environment, instance]);
export const artwork = (driver: string) =>
  driver === "claudeAgent" ? "claude" : driver.slice(0, 128);

export function hudUsage(limits: ServerProviderUsageLimits | undefined, now: number) {
  if (!limits || limits.needsUsageAccess || limits.unavailable || limits.zeroSpendCap)
    return { windows: [] };
  return {
    windows: limits.windows
      .filter((w) => !w.resetsAt || Date.parse(w.resetsAt) > now)
      .map((w) => ({
        id: w.id,
        label: w.label,
        used: w.usedPercent,
        ...(w.resetsAt ? { reset: w.resetsAt } : {}),
      })),
    ...(limits.creditBalance ? { balance: limits.creditBalance } : {}),
  };
}
