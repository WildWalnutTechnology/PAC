import { isPacProduct } from "./product";
import {
  createAnalytics,
  PAC_PROJECT_TOKEN,
  type AnalyticsOperation,
  type AppInteraction,
} from "@pac/analytics";

export const appAnalytics = createAnalytics(
  import.meta.env.VITE_PAC_WEB === "1" ? "web" : "desktop",
  import.meta.env.VITE_PAC_POSTHOG_TOKEN ?? (import.meta.env.PROD ? PAC_PROJECT_TOKEN : ""),
  import.meta.env.VITE_PAC_WEB === "1"
    ? import.meta.env.VITE_PAC_ACO_VERSION
    : import.meta.env.APP_VERSION,
);

export function hasAppAnalytics() {
  return (
    appAnalytics.configured &&
    typeof window !== "undefined" &&
    !window.__pacFormFactor &&
    isPacProduct()
  );
}

// Only the foreground workspace may report. The environment ID is used locally for
// authorization and never becomes a property, distinct ID or storage key.
let current: { id: string; permitted: () => boolean } | null = null;
export function bindAnalytics(id: string, permitted: () => boolean) {
  const binding = { id, permitted };
  current = binding;
  return () => {
    if (current === binding) current = null;
  };
}

export function appUsage(environmentId: string | null, appId?: string) {
  const binding = current;
  return appAnalytics.scoped(
    () =>
      binding !== null &&
      current === binding &&
      binding.id === environmentId &&
      binding.permitted(),
    appId,
  );
}

export function measureAppOperation(
  environmentId: string | null,
  operation: AnalyticsOperation,
  appId?: string,
) {
  const usage = appUsage(environmentId, appId);
  if (operation === "bot_send") usage.action("bot_send_started");
  if (operation === "chat_send") usage.action("chat_send_started");
  if (operation === "file_upload") usage.action("file_upload_started");
  if (operation === "app_install_request") usage.action("app_install_requested");
  if (operation === "app_launch") usage.action("app_launch_requested");
  return usage.measure(operation);
}

// Bind both events to the original workspace. The response and any thrown error stay local.
export function beginSubmission(
  environmentId: string | null,
  operation: AppInteraction,
  appId?: string,
) {
  const usage = appUsage(environmentId, appId);
  usage.action(`${operation}_started`);
  return usage.measure(operation);
}
