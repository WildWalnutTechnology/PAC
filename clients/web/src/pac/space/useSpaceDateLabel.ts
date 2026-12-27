import { useGT, useLocale } from "gt-react";
import { useNowMinute } from "~/hooks/useNowMinute";

/** Compare local calendar dates, including days whose UTC offsets change. */
export function useSpaceDateLabel() {
  const gt = useGT();
  const locale = useLocale();
  const today = new Date(useNowMinute() + ":00Z");
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  return function dateLabel(value: string) {
    const date = new Date(value);
    if (date.toDateString() === today.toDateString()) return gt`Today`;
    if (date.toDateString() === yesterday.toDateString()) return gt`Yesterday`;
    return date.toLocaleDateString(locale, {
      month: "short",
      day: "numeric",
      ...(date.getFullYear() !== today.getFullYear() && { year: "numeric" }),
    });
  };
}
