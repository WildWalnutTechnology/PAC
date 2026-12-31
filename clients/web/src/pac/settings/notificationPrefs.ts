import type { EnvironmentId } from "@t3tools/contracts";
import {
  NOTIFICATIONS,
  inQuietHours,
  normalizeNotificationPrefs,
  notificationAllowed,
  type PacNotificationEvent,
} from "@t3tools/pac-contracts";

import { getClientSettings } from "~/hooks/useSettings";
import { hasDesktopNotifications } from "~/threadNotifications";

import { pacCache, pacCacheKey, pacReadName } from "../cache/pacCache";
import { isPacProduct } from "../product";
import { observeWorkspaceNotification } from "../workspace/workspaceToast";
import { threadNotificationEvent } from "./notificationPrefs.logic";

export const notificationPrefsKey = (id: EnvironmentId) =>
  pacCacheKey(id, pacReadName(NOTIFICATIONS.preferences));

// Notifications can arrive while the connection gate has no workspace mounted.
export function systemAllowed(
  environmentId: EnvironmentId,
  event: PacNotificationEvent | "software-update",
): boolean {
  const prefs = normalizeNotificationPrefs(
    pacCache.read(notificationPrefsKey(environmentId))?.data,
  );
  if (event === "software-update") return !inQuietHours(prefs, new Date());
  return notificationAllowed(prefs, event, "system", new Date());
}

/** Gate for upstream's sound and desktop notification; upstream behaviour outside PAC. */
export function pacThreadNotificationAllowed(
  environmentId: EnvironmentId,
  kind: string,
  status: string,
): boolean {
  return !isPacProduct() || systemAllowed(environmentId, threadNotificationEvent(kind, status));
}

/** Review guides are tasks. A failed run uses the input sound but is never an approval. */
export function guideNotificationMode(environmentId: EnvironmentId, failed: boolean) {
  if (isPacProduct() && !systemAllowed(environmentId, failed ? "task-failed" : "task-finished"))
    return "off";
  return getClientSettings().notificationMode;
}

/** Subscription and outage alerts stay visible across workspaces. */
export function showPacSystemNotification(
  source:
    | "subscription"
    | { environmentId: EnvironmentId; event: PacNotificationEvent | "software-update" },
  title: string,
  body: string,
  /** What a click opens, after the window comes to the front. */
  onClick?: () => void,
): boolean {
  if (source !== "subscription" && !systemAllowed(source.environmentId, source.event)) return false;
  if (
    !hasDesktopNotifications(getClientSettings().notificationMode) ||
    typeof Notification === "undefined" ||
    Notification.permission !== "granted"
  )
    return false;
  try {
    const tag =
      source === "subscription"
        ? `pac:subscription:${title}`
        : source.event === "computer-offline"
          ? `pac:computer-offline:${source.environmentId}`
          : `pac:${source.event}:${source.environmentId}:${title}`;
    const notification = new Notification(title, { body, tag });
    const active =
      source !== "subscription" && source.event !== "computer-offline"
        ? observeWorkspaceNotification(notification)
        : null;
    notification.addEventListener("click", () => {
      if (active && !active()) return;
      notification.close();
      window.focus();
      void window.desktopBridge?.revealWindow().catch(() => undefined);
      onClick?.();
    });
    return true;
  } catch {
    // Some browsers expose Notification but reject desktop presentation.
    return false;
  }
}
