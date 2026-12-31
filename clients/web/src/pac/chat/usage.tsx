import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import type { OrchestrationV2ProviderTurn, ProviderTurnId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { useGT, useLocale, useMessages } from "gt-react";
import { createContext, use, type ReactNode } from "react";

import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { formatContextWindowCompactionMessage } from "~/components/chat/compaction.logic";
import { formatContextWindowTokens } from "~/lib/contextWindow";
import { isPacPhoneDevice } from "../shell/pacPhone";


function UsageTitle({ children }: { children: ReactNode }) {
  const gt = useGT();
  return <div className="font-medium">{children}</div>;
}

const Turns = createContext<ReadonlyMap<ProviderTurnId, OrchestrationV2ProviderTurn> | null>(null);

export function PacUsageProvider({
  turns,
  children,
}: {
  turns: readonly OrchestrationV2ProviderTurn[] | undefined;
  children: ReactNode;
}) {
  const lookup = turns && new Map(turns.map((turn) => [turn.id, turn] as const));
  return <Turns value={lookup ?? null}>{children}</Turns>;
}

export function PacTurnUsage({ id }: { id: ProviderTurnId }) {
  const turn = use(Turns)?.get(id);
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const usage = turn?.turnTokenUsage;
  if (!turn || !usage || usage.localCommand || usage.usageStatus === "unavailable") return null;
  const total =
    usage.inputTokens !== undefined && usage.outputTokens !== undefined
      ? usage.inputTokens + usage.outputTokens
      : null;
  const rows = [
    [gt`Input`, usage.inputTokens],
    [gt`Output`, usage.outputTokens],
    [gt`Cache read`, usage.cachedInputTokens],
    [gt`Cache write`, usage.cacheCreationTokens],
    [gt`Reasoning`, usage.reasoningTokens],
  ] as const;
  const duration =
    turn.startedAt && turn.completedAt
      ? formatDuration(
          DateTime.toEpochMillis(turn.completedAt) - DateTime.toEpochMillis(turn.startedAt),
          m,
        )
      : null;
  const model = turn.model ?? usage.models?.join(", ");
  const summary = [
    model,
    total === null
      ? null
      : gt`${{ usedTokens: formatContextWindowTokens(total, locale) }} tokens used`,
    duration,
  ]
    .filter(Boolean)
    .join(" · ");

  const compact = (undefined);
  const details = (summary || gt`Usage`) + (usage.usageStatus === "partial" ? gt` (partial)` : "");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            data-pac-turn-usage={(undefined)}
            aria-label={(undefined)}
            className="min-w-0 truncate text-xs text-muted-foreground hover:text-foreground"
          />
        }
      >
        {((
          details
        ))}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        padding="compact"
        data-pac-chat-sheet={(undefined)}
        touchBackdrop={isPacPhoneDevice()}
      >
        <UsageTitle>{gt`Main agent tokens (last CLI turn)`}</UsageTitle>

        <dl className="mt-2 grid grid-cols-[1fr_auto] gap-x-6 text-xs tabular-nums">
          {rows.map(([label, value]) =>
            value === undefined ? null : (
              <div key={label} className="contents">
                <dt>{label}</dt>
                <dd>{value.toLocaleString(locale)}</dd>
              </div>
            ),
          )}
        </dl>
      </PopoverPopup>
    </Popover>
  );
}

/** Bot sessions report their current context without billing or compaction metadata. */
export type PacContextUsage = Pick<
  ContextWindowSnapshot,
  "usedTokens" | "maxTokens" | "usedPercentage"
> &
  Partial<Pick<ContextWindowSnapshot, "cost" | "totalProcessedTokens" | "autoCompactThreshold">>;

export function PacContextRing({
  usage,
  onCompact,
}: {
  usage: PacContextUsage;
  onCompact?: (() => void) | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const used =
    usage.usedPercentage === null
      ? null
      : Math.min(100, Math.max(0, Math.round(usage.usedPercentage)));
  const count = formatContextWindowTokens(usage.usedTokens, locale);
  const label =
    used === null
      ? gt`Context: ${{ usedTokens: count }} tokens used`
      : gt`Context: ${{ used }}% used`;
  return (
    <Popover>
      <PopoverTrigger
        render={
          <button
            type="button"
            // Keep the live progress arc in WebKit instead of wrapping it in a native glass button.
            data-phone-inline-controls=""
            data-pac-context-ring=""
            className="grid size-8 shrink-0 place-items-center border-0 bg-transparent text-pac-dim shadow-none backdrop-filter-none! hover:text-pac-fg focus-visible:text-pac-focus focus-visible:outline-none focus-visible:[&>svg]:scale-125"
          />
        }
        aria-label={label}
        title={label}
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
          <circle cx="10" cy="10" r="7" stroke="currentColor" strokeOpacity=".35" strokeWidth="2" />
          {used === null ? null : (
            <circle
              cx="10"
              cy="10"
              r="7"
              pathLength="100"
              stroke="currentColor"
              className={
                used >= 100 ? "text-pac-bad" : used >= 85 ? "text-pac-warn" : "text-pac-fg"
              }
              strokeWidth="2"
              strokeDasharray="100"
              strokeDashoffset={100 - used}
              transform="rotate(-90 10 10)"
              style={{ transitionProperty: "stroke-dashoffset" }}
              data-pac-context-arc=""
            />
          )}
        </svg>
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        padding="compact"
        data-pac-chat-sheet={(undefined)}
        touchBackdrop={isPacPhoneDevice()}
      >
        <UsageTitle>{label}</UsageTitle>
        <p className="mt-1 text-sm tabular-nums">
          {count}
          {usage.maxTokens ? ` / ${formatContextWindowTokens(usage.maxTokens, locale)}` : ""}
        </p>
        {usage.totalProcessedTokens != null ? (
          <p className="text-xs text-muted-foreground">
            {gt`${{ usedTokens: formatContextWindowTokens(usage.totalProcessedTokens, locale) }} tokens used`}
          </p>
        ) : null}
        {usage.cost && /^[A-Z]{3}$/.test(usage.cost.currency) ? (
          <p className="text-xs tabular-nums">
            {new Intl.NumberFormat(locale, {
              style: "currency",
              currency: usage.cost.currency,
            }).format(usage.cost.amount)}
          </p>
        ) : null}
        {usage.autoCompactThreshold ? (
          <p className="mt-1 text-xs text-muted-foreground">
            {formatContextWindowCompactionMessage(usage.autoCompactThreshold, m)}
          </p>
        ) : null}
        {onCompact ? (
          <button type="button" className="mt-2 text-sm underline" onClick={onCompact}>
            {gt`Compact`}
          </button>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
