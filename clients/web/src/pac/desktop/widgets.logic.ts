/**
 * The desktop's widgets and native windows without React: weather words, the 接下来 rows, the
 * usage ring, and how the network overview names a place. ARCHITECTURE 06 · 6.10.
 */
import type { DesktopAgendaItem, DesktopEgress } from "@t3tools/pac-contracts";

/** WMO weather codes (open-meteo) folded into the words the widget shows. */
export type WeatherKind =
  | "clear"
  | "partly-cloudy"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "snow"
  | "showers"
  | "thunderstorm";

export function weatherKind(code: number): WeatherKind {
  if (code <= 1) return "clear";
  if (code === 2) return "partly-cloudy";
  if (code === 3) return "cloudy";
  if (code === 45 || code === 48) return "fog";
  if (code >= 51 && code <= 57) return "drizzle";
  if ((code >= 61 && code <= 67) || code === 80 || code === 81 || code === 82)
    return code >= 80 ? "showers" : "rain";
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";
  if (code >= 95) return "thunderstorm";
  return "cloudy";
}

export interface AgendaRow {
  readonly id: string;
  readonly kind: DesktopAgendaItem["kind"];
  readonly title: string;
  /** "15:00"; "11/17 09:00" on another day; all-day events carry no time. */
  readonly time: string | null;
  /** Days from today: 0 today, 1 tomorrow… */
  readonly dayOffset: number;
  readonly allDay: boolean;
}

const pad = (value: number) => String(value).padStart(2, "0");
const DAY_MS = 86_400_000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** The widget's rows, soonest first, at most `limit`; past items are dropped. */
export function agendaRows(
  items: ReadonlyArray<DesktopAgendaItem>,
  now: Date,
  limit = 2,
): AgendaRow[] {
  const today = startOfDay(now);
  const rows: AgendaRow[] = [];
  for (const item of items) {
    const allDay = item.allDay === true;
    const at = allDay
      ? (() => {
          const [y, m, d] = item.startsAt.slice(0, 10).split("-").map(Number);
          return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1);
        })()
      : new Date(item.startsAt);
    if (Number.isNaN(at.getTime())) continue;
    if (!allDay && at.getTime() < now.getTime()) continue;
    if (allDay && startOfDay(at) < today) continue;
    const dayOffset = Math.round((startOfDay(at) - today) / DAY_MS);
    const clock = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
    rows.push({
      id: item.id,
      kind: item.kind,
      title: item.title,
      time: allDay
        ? null
        : dayOffset === 0
          ? clock
          : `${at.getMonth() + 1}/${at.getDate()} ${clock}`,
      dayOffset,
      allDay,
    });
    if (rows.length === limit) break;
  }
  return rows;
}

export interface UsageWindowLike {
  readonly kind: "session" | "weekly" | "monthly" | "other";
  readonly usedPercent: number;
  readonly resetsAt?: string | undefined;
}

export interface UsageSummary {
  readonly kind: "monthly" | "weekly";
  /** Whole percent used, 0–100. */
  readonly percent: number;
  /** Whole days until the window resets; null when the provider does not say. */
  readonly daysLeft: number | null;
}

/**
 * 本月用量: the tightest monthly limit of the Harness accounts on this computer, or the tightest
 * weekly one when no provider reports a month. Null when there is no such limit to show.
 */
export function usageSummary(
  providers: ReadonlyArray<{
    readonly usageLimits?: { readonly windows: ReadonlyArray<UsageWindowLike> } | undefined;
  }>,
  now: number,
): UsageSummary | null {
  const windows = providers.flatMap((provider) => provider.usageLimits?.windows ?? []);
  for (const kind of ["monthly", "weekly"] as const) {
    const candidates = windows.filter(
      (window) => window.kind === kind && Number.isFinite(window.usedPercent),
    );
    if (candidates.length === 0) continue;
    const tightest = candidates.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a));
    const reset = tightest.resetsAt ? Date.parse(tightest.resetsAt) : Number.NaN;
    return {
      kind,
      percent: Math.min(100, Math.max(0, Math.round(tightest.usedPercent))),
      daysLeft: Number.isFinite(reset) ? Math.max(0, Math.ceil((reset - now) / DAY_MS)) : null,
    };
  }
  return null;
}

/** Localize the country, suppressing repeated city, region and country names. */
export function egressPlace(egress: DesktopEgress, locale: string): string | null {
  if (!egress.ok) return null;
  let country = egress.country ?? null;
  let countryName: string | undefined;
  if (country && /^[A-Z]{2}$/.test(country)) {
    try {
      // Providers return the other fields in English even on a localized desktop.
      countryName = new Intl.DisplayNames(["en"], { type: "region" }).of(country);
      country = new Intl.DisplayNames([locale], { type: "region" }).of(country) ?? country;
    } catch {
      // keep the code
    }
  }
  const parts = [egress.city, egress.region].filter((part) => part !== countryName);
  parts.push(country ?? undefined);
  const place = parts.filter((part): part is string => typeof part === "string" && part !== "");
  return place.length > 0 ? [...new Set(place)].join(" · ") : null;
}
