import { TOOLS, type ToolCallRecord } from "@t3tools/pac-contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT, useLocale } from "gt-react";
import {
  ArrowUpRightIcon,
  BookOpenIcon,
  ChevronRightIcon,
  ClockIcon,
  PlugIcon,
  RefreshCwIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";

import { PacSkeletonRows } from "../cache/PacLoading";
import { usePacComputer, usePacResource } from "../usePacApi";
import { MiniBadge, PillButton, ScopeTag, Segmented, SettingsPageBody } from "../settings/ui";
import { PhoneMemoryChrome } from "./PhoneMemoryChrome";
import { usePacCompact } from "../shell/pacPhone";
import { useOpenMemoryView } from "./useMemoryNav";

type Result = ToolCallRecord["status"] | "all";

export function ToolActivity({ preview = false }: { readonly preview?: boolean }) {
  const gt = useGT();
  const compact = usePacCompact();
  const locale = useLocale();
  const open = useOpenMemoryView();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const [filter, setFilter] = useState<Result>("all");
  const [limit, setLimit] = useState(25);
  // This is the computer's recent call log. A memory search does not identify which entries were used.
  const history = usePacResource<{ calls: ToolCallRecord[] }>(TOOLS.calls, {
    query: { limit: preview ? "3" : "200" },
    persist: false,
    reportRefreshErrors: true,
  });
  const calls = history.data?.calls ?? [];
  const visible = calls.filter((call) => filter === "all" || call.status === filter);
  const labels = { all: gt`All`, ok: gt`Returned`, denied: gt`Denied`, error: gt`Error` };
  const titles: Readonly<Record<string, string>> = {
    pac_memory_recall: gt`Recall memories`,
    pac_memory_save: gt`Save memory`,
    pac_memory_forget: gt`Forget memory`,
    pac_skills_search: gt`Search skills`,
    pac_skills_read: gt`Read skill`,
    pac_computer_use: gt`Computer use`,
  };
  const dates = new Intl.DateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const items = (
    <section className="min-w-0">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold leading-6">{gt`Recent tool calls`}</h2>
        {preview ? (
          <PillButton
            className="px-2 text-pac-sm font-medium text-muted-foreground"
            tone="ghost"
            onClick={() => open("activity")}
          >
            {gt`View all`}
            <ChevronRightIcon />
          </PillButton>
        ) : (
          <Segmented<Result>
            value={filter}
            label={gt`Status`}
            onChange={(value) => {
              setFilter(value);
              setLimit(25);
            }}
            options={(["all", "ok", "error", "denied"] as const).map((value) => ({
              value,
              label: labels[value],
            }))}
          />
        )}
      </div>
      {history.error ? (
        <div
          className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground"
          role="alert"
        >
          {gt`Could not load tool calls`}
          <PillButton tone="ghost" onClick={history.reload}>{gt`Try again`}</PillButton>
        </div>
      ) : null}
      {history.loading && !history.data ? <PacSkeletonRows rows={3} /> : null}
      {history.data && !history.error && !visible.length ? (
        <div className="flex items-center gap-2 border-t border-foreground/8 py-5 text-sm text-muted-foreground">
          <ClockIcon className="size-4" />
          {filter === "all" ? gt`No calls recorded` : gt`No matching calls`}
        </div>
      ) : null}
      <ul className="divide-y divide-foreground/8">
        {visible.slice(0, preview ? 3 : limit).map((call, index) => {
          const memory = call.tool.startsWith("pac_memory_");
          const Icon = memory
            ? BookOpenIcon
            : call.tool.startsWith("pac_mcp_")
              ? PlugIcon
              : WrenchIcon;
          const at = Date.parse(call.at);
          const threadId = call.threadId;
          const title = Object.hasOwn(titles, call.tool) ? titles[call.tool] : undefined;
          const name = title ?? call.tool.replace(/^pac_mcp_/u, "MCP · ").replaceAll("_", " ");
          return (
            <li
              key={call.logId ?? call.at + call.tool + index}
              className="flex min-w-0 items-center gap-3 py-3"
            >
              <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-pac-running-blue/8 text-pac-chart-blue">
                <Icon className="size-4.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium wrap-anywhere">{name}</span>
                {!preview && name !== call.tool && (
                  <code className="block text-xs leading-5 text-muted-foreground wrap-anywhere">
                    {call.tool}
                  </code>
                )}
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs leading-5 text-muted-foreground tabular-nums">
                  <time dateTime={call.at}>{Number.isFinite(at) ? dates.format(at) : "–"}</time>
                  <span>
                    · {call.durationMs}
                    {" ms"}
                  </span>
                  {!preview && computer && threadId && !call.botId ? (
                    <button
                      type="button"
                      onClick={() =>
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: { environmentId: computer.environmentId, threadId },
                        })
                      }
                      className="inline-flex min-h-7 items-center gap-1 rounded-md text-pac-chart-blue hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-11"
                    >
                      {gt`Open conversation`}
                      <ArrowUpRightIcon className="size-3.5" />
                    </button>
                  ) : null}
                </span>
              </span>
              <MiniBadge
                className={
                  call.status === "ok"
                    ? "text-pac-ok-text"
                    : call.status === "denied"
                      ? "text-pac-warn-text"
                      : "text-pac-bad-text"
                }
                tone={call.status === "ok" ? "ok" : call.status === "denied" ? "warn" : "error"}
              >
                {labels[call.status]}
              </MiniBadge>
            </li>
          );
        })}
      </ul>
      {!preview && visible.length > limit ? (
        <div className="flex justify-center pt-3">
          <PillButton onClick={() => setLimit(limit + 25)}>{gt`Load more`}</PillButton>
        </div>
      ) : null}
    </section>
  );
  if (preview) return items;
  if (compact)
    return (
      <PhoneMemoryChrome
        page="activity"
        title={gt`Activity`}
        standalone
        actions={
          <button
            type="button"
            data-pac-phone-circle=""
            aria-label={gt`Refresh`}
            disabled={history.loading || history.refreshing}
            onClick={history.reload}
          >
            <RefreshCwIcon size={20} />
          </button>
        }
        aside={
          <button
            type="button"
            onClick={() => open("library/timeline")}
          >{gt`Memory timeline`}</button>
        }
      >
        <div data-aios-activity="">{items}</div>
      </PhoneMemoryChrome>
    );
  return (
    <SettingsPageBody
      title={gt`Activity`}
      tag={<ScopeTag scope="computer" computer={computer} />}
      actions={
        <>
          <PillButton tone="ghost" onClick={() => open("library/timeline")}>
            <ClockIcon />
            {gt`Memory timeline`}
          </PillButton>
          <PillButton disabled={history.loading || history.refreshing} onClick={history.reload}>
            <RefreshCwIcon />
            {gt`Refresh`}
          </PillButton>
        </>
      }
    >
      {items}
    </SettingsPageBody>
  );
}
