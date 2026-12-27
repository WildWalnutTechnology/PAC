import { msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

import { pacRelativeTime } from "./relativeTime.logic";

/** The design's short sidebar time for an ISO timestamp or epoch milliseconds: 刚刚, 12分, 5时, 昨天, 4天, 11/2. */
export function pacRelativeTimeLabel(
  timestamp: string | number,
  nowMs: number,
  resolve: MessageResolver,
  locale: string,
  style: "sidebar" | "relative" = "sidebar",
): string {
  const atMs = typeof timestamp === "number" ? timestamp : Date.parse(timestamp);
  if (!Number.isFinite(atMs)) return "";
  const time = pacRelativeTime(atMs, nowMs);
  if (style === "relative" && "count" in time) {
    return new Intl.RelativeTimeFormat(locale, { style: "short", numeric: "auto" }).format(
      -time.count,
      time.kind,
    );
  }
  switch (time.kind) {
    case "now":
      return resolve(msg({ context: "PAC sidebar: activity less than a minute ago" })`now`);
    case "minutes":
      return resolve(
        msg({ context: "PAC sidebar: minutes ago, very short" })`${{ count: time.count }}m`,
      );
    case "hours":
      return resolve(
        msg({ context: "PAC sidebar: hours ago, very short" })`${{ count: time.count }}h`,
      );
    case "yesterday":
      return resolve(msg({ context: "PAC sidebar: activity time" })`Yesterday`);
    case "days":
      return resolve(
        msg({ context: "PAC sidebar: days ago, very short" })`${{ count: time.count }}d`,
      );
    case "date":
      return time.at.toLocaleDateString(
        locale,
        time.sameYear
          ? { month: "numeric", day: "numeric" }
          : { year: "numeric", month: "numeric", day: "numeric" },
      );
  }
}
