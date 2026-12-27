import type { EnvironmentId, ServerProvider } from "@t3tools/contracts";
import { useLocale, useMessages } from "gt-react";
import { useScopedSettings } from "~/components/settings/useScopedSettings";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useManagedPolicy } from "~/state/managedPolicy";
import { agentDefaults } from "./agentDefault.logic";
import { formatUpcomingTimestamp } from "~/timestampFormat";

// Use the same locale for dates and times, including year boundaries on a
// computer whose browser language differs from the PAC interface.
export function useAgentClock() {
  const locale = useLocale();
  const resolve = useMessages();
  const setting = usePrimarySettings((settings) => settings.timestampFormat);
  const format =
    setting !== "locale"
      ? setting
      : new Intl.DateTimeFormat(locale, { hour: "numeric" }).resolvedOptions().hour12
        ? "12-hour"
        : "24-hour";
  return (iso: string, now: number) => {
    const date = new Date(iso);
    const afterTomorrow = new Date(now);
    afterTomorrow.setHours(0, 0, 0, 0);
    afterTomorrow.setDate(afterTomorrow.getDate() + 2);
    if (!(date >= afterTomorrow))
      return formatUpcomingTimestamp(iso, format, now, undefined, resolve);
    return new Intl.DateTimeFormat(locale, {
      ...(new Date(now).getFullYear() !== date.getFullYear() ? { year: "numeric" } : {}),
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hourCycle: format === "12-hour" ? "h12" : "h23",
    }).format(date);
  };
}

export function useAgentOverview(
  environmentId: EnvironmentId | null,
  providers: readonly ServerProvider[],
) {
  const settings = useScopedSettings();
  const policy = useManagedPolicy(environmentId);
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const defaults = agentDefaults(settings, providers, policy, now, useMessages());
  return { defaults, now, policy };
}
