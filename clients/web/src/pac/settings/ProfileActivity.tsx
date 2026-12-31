import { PacMorphIcon } from "../PacMorphIcon";
import { TouchLoading } from "../cache/PhoneLoading";
import { useNowMinute } from "~/hooks/useNowMinute";
import { Tooltip, TooltipTrigger, TooltipPopup } from "~/components/ui/tooltip";
import { UsageDay } from "@t3tools/contracts";
import { useQuietThreadShells } from "~/state/entities";
import { part, plural, useGT, useLocale } from "gt-react";
import { PanelsTopLeft, Monitor } from "lucide-react";
import { useState, type ReactNode } from "react";
import { DESKTOP } from "@t3tools/pac-contracts";
import { useUsage } from "~/state/usage";
import { usePacResource, usePacComputer } from "../usePacApi";
import { PillButton, SettingsBlock, SettingsLine } from "./ui";
import { DesktopGlyph } from "../desktop/glyphs";

const dayMs = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
type Ranking = Array<{ id?: string; name: string; count: number }>;
const rankingLimit = 10;

function AppRanking({ apps }: { readonly apps: Ranking }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? apps : apps.slice(0, rankingLimit);
  const peak = Math.max(1, apps[0]?.count ?? 0);
  return (
    <>
      <ol className="grid grid-cols-1 gap-x-10 gap-y-2 @min-[560px]:grid-cols-2">
        {visible.map(({ id, name, count }) => (
          <li key={id ?? name} className="flex min-h-11 min-w-0 items-center gap-3">
            <DesktopGlyph kind="app" appId={id ?? name} size={32} />
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate text-sm font-medium">{name}</span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {gt`${plural({ count }, { one: part`${{ count }} time`, other: part`${{ count }} times` })}`}
                </span>
              </div>
              <div aria-hidden className="h-1 overflow-hidden rounded-full bg-foreground/10">
                <div
                  className="h-full rounded-full bg-foreground/70"
                  style={{ width: `${(count / peak) * 100}%` }}
                />
              </div>
            </div>
          </li>
        ))}
      </ol>
      {apps.length > rankingLimit && (
        <PillButton
          tone="ghost"
          className="mt-3 self-center"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? gt`Show less` : gt`View all`}
          <PacMorphIcon name={expanded ? "down" : "right"} />
        </PillButton>
      )}
    </>
  );
}

function activityWindow(today: number) {
  return {
    sinceDay: UsageDay.make(isoDay(today - 364 * dayMs)),
    untilDay: UsageDay.make(isoDay(today)),
    timeZone: "UTC",
  };
}

export function ProfileActivity({ children }: { children?: ReactNode }) {
  const gt = useGT();
  const locale = useLocale();
  const number = new Intl.NumberFormat(locale).format;
  const today = Date.parse(useNowMinute().slice(0, 10));
  const first = today - 364 * dayMs;
  // useUsage compares the answered window by identity as new summaries arrive.
  const [usageWindow, setUsageWindow] = useState(() => activityWindow(today));
  if (usageWindow.untilDay !== isoDay(today)) setUsageWindow(activityWindow(today));
  const usage = useUsage(usageWindow);
  const answered = usage.selectedEnvironments.some((e) => e.summary !== null);
  const daily = new Map(usage.merged.daily.map((d) => [d.day, d.totalTokens]));
  const days = [];
  let peak = 0,
    streak = 0,
    longest = 0;
  for (let i = 0; i < 365; i++) {
    const day = isoDay(first + i * dayMs);
    const value = daily.get(day) ?? 0;
    peak = Math.max(peak, value);
    streak = value > 0 ? streak + 1 : 0;
    longest = Math.max(longest, streak);
    days.push({ day, value });
  }
  const threads = useQuietThreadShells();
  const longestMs = threads.reduce((max, thread) => {
    const run = thread.latestRun;
    if (!run?.completedAt || !run.startedAt || Date.parse(run.startedAt) < first) return max;
    return Math.max(max, Date.parse(run.completedAt) - Date.parse(run.startedAt));
  }, 0);
  const [mode, setMode] = useState("daily");
  const [selection, setSelection] = useState("");
  const blocks = [];
  const step = mode === "weekly" ? 7 : 1;
  let cumulative = 0;
  for (let i = 0; i < days.length; i += step) {
    const value = days.slice(i, i + step).reduce((n, v) => n + v.value, 0);
    cumulative += value;
    blocks.push({ day: days[i]!.day, value: mode === "cumulative" ? cumulative : value });
  }
  const max = Math.max(1, ...blocks.map((b) => b.value));
  const cells =
    mode === "cumulative" && answered
      ? null
      : blocks.map((b) => {
          const label = answered
            ? gt`${{ day: b.day }} · ${{ count: number(b.value) }} tokens`
            : b.day;
          return (
            <Tooltip key={b.day}>
              <TooltipTrigger
                render={<button type="button" />}
                disabled={!answered}
                aria-label={label}
                onClick={() => setSelection(label)}
                className={
                  b.value > 0
                    ? "aspect-square min-w-0 bg-primary"
                    : "aspect-square min-w-0 bg-foreground"
                }
                style={{
                  borderRadius: 3,
                  opacity: b.value === 0 ? 0.1 : 0.25 + 0.75 * Math.sqrt(b.value / max),
                }}
              />
              <TooltipPopup>{label}</TooltipPopup>
            </Tooltip>
          );
        });
  const { computer } = usePacComputer();
  const apps = usePacResource<Ranking>(DESKTOP.popular);
  const model = usage.merged.models.toSorted((a, b) => b.totalTokens - a.totalTokens)[0];
  return (
    <>
      <div data-pac-profile-metrics="" aria-label={gt`Usage over the past year`}>
        {[
          [gt`Tokens in the past year`, answered ? number(usage.merged.totalTokens) : "–"],
          [gt`Peak daily tokens`, answered ? number(peak) : "–"],
          [
            gt`Longest recent task`,
            longestMs ? gt`${{ minutes: Math.max(1, Math.round(longestMs / 60000)) }} min` : "–",
          ],
          [gt`Longest streak`, answered ? gt`${{ longest }} d` : "–"],
          [gt`Current streak`, answered ? gt`${{ streak }} d` : "–"],
        ].map(([label, value]) => (
          <div key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      <SettingsBlock title={gt`Featured work`}>
        <div data-pac-featured-empty="">
          <div aria-hidden="true" data-pac-featured-stack="">
            <PanelsTopLeft />
            <Monitor />
          </div>
          <span>{gt`No featured Windows projects yet`}</span>
        </div>
      </SettingsBlock>
      {children}
      <SettingsBlock
        title={gt`Token activity`}
        action={
          <div className="flex gap-3 text-sm" role="group" aria-label={gt`Activity view`}>
            {Object.entries({
              daily: gt`Daily`,
              weekly: gt`Weekly`,
              cumulative: gt`Cumulative`,
            }).map(([item, label]) => (
              <button
                key={label}
                aria-pressed={mode === item}
                className={mode === item ? "font-semibold" : "text-muted-foreground"}
                onClick={() => {
                  setMode(item);
                  setSelection("");
                }}
              >
                {label}
              </button>
            ))}
          </div>
        }
      >
        <div className="overflow-x-auto py-3">
          {mode === "cumulative" && answered ? (
            <svg
              role="img"
              aria-label={gt`Cumulative tokens over the past year`}
              viewBox="0 0 730 110"
              className="block w-full text-primary"
            >
              <polyline
                points={blocks.map((b, i) => i * 2 + "," + (105 - (100 * b.value) / max)).join(" ")}
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
              />
            </svg>
          ) : (
            <div
              className="grid min-w-[34rem] grid-flow-col gap-0.75 [&>button]:backdrop-filter-none!"
              style={{ gridTemplateRows: mode === "weekly" ? "1fr" : "repeat(7,1fr)" }}
            >
              {cells}
            </div>
          )}
          <div
            aria-hidden="true"
            className="mt-1 flex min-w-[34rem] justify-between text-xs text-muted-foreground"
          >
            {days
              .filter((d) => d.day.endsWith("-01"))
              .map((d) => (
                <span key={d.day}>
                  {new Date(d.day).toLocaleString(locale, { month: "short", timeZone: "UTC" })}
                </span>
              ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            {answered
              ? (selection || isoDay(first) + " – " + isoDay(today)) + " · UTC"
              : usage.isPending
                ? gt`Loading usage…`
                : gt`No usage data available`}
            {usage.isPartial ? " · " + gt`Some computers have not reported yet` : ""}
          </p>
        </div>
      </SettingsBlock>
      <SettingsBlock
        title={gt`Popular apps`}
        action={
          <span className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            {computer && <span className="truncate">{computer.label}</span>}
            {computer && <span>·</span>}
            <span className="shrink-0">{gt`Last 30 days`}</span>
          </span>
        }
      >
        {apps.data?.length ? (
          <AppRanking key={computer?.environmentId} apps={apps.data} />
        ) : (
          <p className="py-2 text-sm text-muted-foreground">
            {apps.error ? (
              gt`Records are temporarily unavailable`
            ) : apps.loading ? (
              <TouchLoading />
            ) : (
              gt`No usage yet`
            )}
          </p>
        )}
      </SettingsBlock>
      <SettingsBlock title={gt`Insights`}>
        {model ? (
          <SettingsLine
            title={gt`Model with the most tokens`}
            description={gt`Past year`}
            control={model.model}
          />
        ) : (
          <p className="py-3 text-sm text-muted-foreground">{gt`Model usage will appear here.`}</p>
        )}
      </SettingsBlock>
    </>
  );
}
