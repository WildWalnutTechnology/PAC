import { getActiveLocale } from "../messages";
import type { MessageResolver } from "~/i18n/messages";
import { formatRelativeTimeLabel } from "@t3tools/client-runtime/relative-time";

export function formatSpaceTime(iso: string | undefined, resolve: MessageResolver): string {
  if (!iso) return "";
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return "";
  const now = Date.now();
  return now - timestamp < 30 * 86_400_000
    ? formatRelativeTimeLabel(iso, resolve, now)
    : new Date(timestamp).toLocaleDateString(getActiveLocale());
}
