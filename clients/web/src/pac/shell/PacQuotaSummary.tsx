import { useAtomValue } from "@effect/atom-react";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";
import type { ProviderInstanceId } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  remainingPercent,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react";
import { GaugeIcon } from "lucide-react";
import { useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useShownThreadRouteTarget } from "~/hooks/useShownThreadRouteTarget";
import { composerTargetKey, useComposerDraftStore } from "~/composerDraftStore";
import { useQuietThreadShell } from "~/state/entities";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { cn } from "~/lib/utils";
import { isPacliProvider } from "../PacliIcon";
import { CreditRing, creditSummary, MemoryBalance } from "../memory/MemoryBalance";
import { useRouterBalance } from "../memory/PacRouterUsage";
import { usePacWorkspaceId } from "../workspaceScope";
import { useComposerQuota } from "./composerQuota";

const API_AUTH_TYPES = new Set(["apiKey", "customEndpoint", "bedrock", "amazonBedrock"]);

function describeQuotaWindow(window: LimitPoolWindow) {
  const [member] = window.members;
  const reported = member?.account.limits.windows.find((entry) => entry.id === member.window.id);
  const single = window.members.length === 1 ? reported : undefined;
  const isFiveHour =
    window.kind === "session" &&
    window.label === "Session" &&
    window.members.some(({ account, window }) =>
      account.limits.windows.some(
        (entry) => entry.id === window.id && entry.windowDurationMins === 300,
      ),
    );
  return {
    window,
    isFiveHour,
    isWeekly: window.kind === "weekly" && !reported?.modelIds?.length && window.label === "Weekly",
    remaining: single ? remainingPercent(single) : window.remainingPercent,
    resetsAt: single?.resetsAt,
    showMissingReset: single !== undefined && member?.account.driver === "antigravity",
  };
}

function QuotaWindow({
  quota,
  now,
}: {
  readonly quota: ReturnType<typeof describeQuotaWindow>;
  readonly now: number;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = usePrimarySettings((settings) => settings.timestampFormat);
  const { window, isFiveHour, isWeekly, remaining, resetsAt, showMissingReset } = quota;
  const label = isFiveHour
    ? gt({ context: "PAC sidebar: the plan's 5-hour usage window" })`5-hour limit`
    : isWeekly
      ? gt({ context: "PAC sidebar: the plan's weekly usage window" })`Weekly limit`
      : window.label;
  const resetLabel =
    resetsAt && Date.parse(resetsAt) > now
      ? gt`Resets ${{ resetsAt: formatUpcomingTimestamp(resetsAt, timestampFormat, now, undefined, messages) }}`
      : showMissingReset
        ? gt`Next reset time not reported`
        : null;
  return (
    <div className="px-3 py-2">
      <div className="flex items-baseline justify-between gap-3 text-sm">
        <dt className="min-w-0">{label}</dt>
        <dd className="shrink-0 tabular-nums">{gt`${{ remaining }}% left`}</dd>
      </div>
      {resetLabel && (
        <dd className="mt-1 text-right text-xs text-muted-foreground">{resetLabel}</dd>
      )}
    </div>
  );
}

export function PacQuotaSummary(props: {
  readonly placement: "rail" | "footer";
  readonly onManage?: () => void;
}) {
  const router = useRouter();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const { shownTarget } = useShownThreadRouteTarget();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const thread = useQuietThreadShell(shownTarget?.kind === "server" ? shownTarget.threadRef : null);
  const target = shownTarget?.kind === "server" ? shownTarget.threadRef : shownTarget?.draftId;
  const targetKey = target ? composerTargetKey(target) : null;
  const live = useComposerQuota(targetKey);
  const draftEnvironmentId = useComposerDraftStore((store) =>
    shownTarget?.kind === "draft"
      ? store.getDraftSession(shownTarget.draftId)?.environmentId
      : undefined,
  );
  const draftProvider = useComposerDraftStore((store) =>
    target ? store.getComposerDraft(target)?.activeProvider : undefined,
  );
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const environmentId =
    live?.environmentId ??
    (shownTarget?.kind === "server"
      ? shownTarget.threadRef.environmentId
      : (draftEnvironmentId ?? primaryEnvironmentId));
  const selectedId = usePacWorkspaceId() ?? environmentId;
  // A provider of another computer has no quota on the one being shown.
  const providerId =
    environmentId === selectedId
      ? (live?.providerId ??
        draftProvider ??
        thread?.runtime?.providerInstanceId ??
        thread?.modelSelection.instanceId ??
        thread?.providerInstanceId)
      : null;
  const selected =
    selectedId === null
      ? presentations
      : new Map([...presentations].filter(([id]) => id === selectedId));

  return (
    <PacQuotaPopover
      placement={props.placement}
      presentations={selected}
      providerId={providerId}
      targetKey={targetKey}
      model={
        live?.model ??
        (thread?.modelSelection.instanceId === providerId ? thread?.modelSelection.model : null)
      }
      onOpen={({ hasExpiredWindow }) => {
        if (selectedId === null) return;
        const presentation = presentations.get(selectedId);
        if (presentation?.connection.phase !== "connected" || presentation.serverConfig === null) {
          return;
        }
        void refreshUsageLimits(
          selectedId,
          () => refreshProviders({ environmentId: selectedId, input: { limitsOnly: true } }),
          !hasExpiredWindow,
        );
      }}
      onManage={() => {
        props.onManage?.();
        void router.navigate({ to: "/usage" });
      }}
    />
  );
}

export function PacQuotaPopover(props: {
  readonly placement: "rail" | "footer";
  readonly presentations: LimitPresentations;
  readonly providerId: ProviderInstanceId | null | undefined;
  readonly targetKey?: string | null;
  readonly model?: string | null | undefined;
  readonly onManage: () => void;
  readonly onOpen?: ((input: { readonly hasExpiredWindow: boolean }) => void) | undefined;
}) {
  const gt = useGT();
  const nowMinute = useNowMinute();
  const now = Date.parse(`${nowMinute}:00Z`);
  const rail = props.placement === "rail";
  const scope = JSON.stringify([...props.presentations.keys()].sort());
  const [saved, setSaved] = useLocalStorage(`pac:quota-source:${scope}`, "", Schema.String);
  const context = JSON.stringify([scope, props.targetKey, props.providerId, props.model]);
  const [preview, setPreview] = useState<{ context: string; key: string } | null>(null);
  if (preview && preview.context !== context) setPreview(null);
  const sourceKey = rail ? preview?.key : saved;
  const choices = [...props.presentations].flatMap(([environment, presentation]) =>
    (presentation.serverConfig?.providers ?? [])
      .filter((provider) => provider.enabled)
      .map((provider) => ({
        key: `${environment}:${provider.instanceId}`,
        environment,
        entry: presentation.entry,
        provider,
        label:
          provider.displayName ||
          providerClients.get(provider.driver)?.label ||
          provider.instanceId,
      })),
  );
  const selected = choices.find((entry) => entry.key === sourceKey);
  const current = props.providerId
    ? choices.find((entry) => entry.provider.instanceId === props.providerId)
    : props.targetKey
      ? undefined
      : (choices.find((entry) => entry.provider.usageLimits) ?? choices[0]);
  const sourceEntry = selected ?? current;
  const chosen = sourceEntry?.provider;
  const driver = chosen?.driver;
  const providerLabel = sourceEntry?.label;
  const pacli = isPacliProvider({
    instanceId: chosen?.instanceId,
    driverKind: driver,
    displayName: providerLabel,
  });
  const routerBalance = useRouterBalance(pacli);
  const creditLeft = routerBalance ? creditSummary(routerBalance.resource)?.left : undefined;
  // Pool only the selected instance. A different login on the same driver has its own limits.
  const [account] = sourceEntry
    ? collectLimitAccounts(
        new Map([
          [
            sourceEntry.environment,
            {
              entry: sourceEntry.entry,
              serverConfig: { providers: [sourceEntry.provider] },
            },
          ],
        ]),
      )
    : [];
  const model = sourceEntry === current ? props.model : null;
  const pool = account && collectLimitPools([account], Date.parse(account.limits.checkedAt))[0];
  const apiAuth =
    chosen?.auth.type && API_AUTH_TYPES.has(chosen.auth.type) ? (chosen.auth.label ?? "API") : null;
  const windows =
    pool && !apiAuth
      ? displayLimitWindows(pool).filter((window) => {
          const ids = window.members[0]?.window.modelIds;
          return (
            !model ||
            !ids?.length ||
            ids.includes(model) ||
            ids.includes(model.replace(/\[1m\]$/i, ""))
          );
        })
      : [];
  const quotas = windows.map(describeQuotaWindow);
  const weekly = quotas.find((quota) => quota.isWeekly);
  const fiveHour = quotas.find((quota) => quota.isFiveHour);
  const rings = [weekly, fiveHour].filter((quota) => quota !== undefined);
  if (rings.length === 0 && quotas[0]) rings.push(quotas[0]);
  const plan = pacli ? null : (apiAuth ?? account?.plan ?? chosen?.auth.label);
  const creditBalance = apiAuth ? undefined : account?.limits.creditBalance;
  const usageLabel = gt`View usage details`;
  const triggerLabel = providerLabel ? `${providerLabel} · ${usageLabel}` : usageLabel;
  const source = [providerLabel, plan].filter(Boolean).join(" · ");

  return (
    <Tooltip>
      <Popover
        onOpenChange={(open) => {
          if (!open) {
            setPreview(null);
            return;
          }
          // oxlint-disable-next-line react/purity -- Event handler samples the current clock on popover open (oxc#27309).
          const currentNow = Date.now();
          props.onOpen?.({
            hasExpiredWindow: quotas.some(
              (quota) => quota.resetsAt !== undefined && Date.parse(quota.resetsAt) <= currentNow,
            ),
          });
        }}
      >
        <PopoverTrigger
          render={
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={triggerLabel}
                  data-pac-quota-trigger=""
                  className={cn(
                    "flex shrink-0 items-center gap-2 rounded-lg text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-foreground/40 data-popup-open:bg-sidebar-row-active",
                    rail
                      ? "size-11 justify-center"
                      : "min-h-9 w-full px-3 text-sm pointer-coarse:min-h-11",
                  )}
                />
              }
            />
          }
        >
          <span
            className={cn("relative grid shrink-0 place-items-center", rail ? "size-8" : "size-10")}
          >
            {pacli ? (
              <CreditRing left={creditLeft} />
            ) : (
              <>
                <svg
                  aria-hidden="true"
                  viewBox="0 0 40 40"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  className="pointer-events-none absolute inset-0 size-full -rotate-90"
                >
                  <circle
                    cx="20"
                    cy="20"
                    r="19"
                    opacity="0.3"
                    strokeDasharray={rings.length === 0 ? "2 2" : undefined}
                  />
                  {rings.map((quota, index) => (
                    <g key={quota.window.id} data-quota-ring={quota.window.kind}>
                      {index === 1 ? <circle cx="20" cy="20" r="15" opacity="0.3" /> : null}
                      <circle
                        cx="20"
                        cy="20"
                        r={index === 0 ? 19 : 15}
                        pathLength="100"
                        strokeDasharray={`${quota.remaining} 100`}
                      />
                    </g>
                  ))}
                </svg>
                {driver && providerLabel ? (
                  <ProviderInstanceIcon
                    driverKind={driver}
                    displayName={providerLabel}
                    accentColor={chosen?.accentColor}
                    acpRegistryIconUrl={chosen?.iconUrl}
                    className="size-4 shrink-0"
                    iconClassName="size-4"
                  />
                ) : (
                  <GaugeIcon aria-hidden className="size-4 shrink-0" />
                )}
              </>
            )}
          </span>
          {rail ? null : usageLabel}
        </PopoverTrigger>
        <PopoverPopup
          aria-label={usageLabel}
          side={rail ? "right" : "top"}
          align={rail ? "end" : "start"}
          sideOffset={8}
          width="md"
          padding="none"
        >
          <div className="p-2">
            {choices.length > 1 ? (
              <div className="px-2 pb-1">
                <Select
                  value={selected?.key ?? ""}
                  onValueChange={(key) => {
                    if (rail) setPreview(key ? { context, key } : null);
                    else setSaved(key ?? "");
                  }}
                >
                  <SelectTrigger
                    size="sm"
                    className="w-full"
                    aria-label={gt`Usage source: ${{ source }}`}
                  >
                    <SelectValue>{gt`Usage source: ${{ source }}`}</SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="start" alignItemWithTrigger={false}>
                    <SelectItem value="">{gt`Automatic`}</SelectItem>
                    {choices.map((entry) => (
                      <SelectItem key={entry.key} value={entry.key}>
                        {entry.label}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : source ? (
              <p className="px-3 py-2 text-xs text-muted-foreground">
                {gt`Usage source: ${{ source }}`}
              </p>
            ) : null}
            <div className="border-y border-border py-1">
              {pacli ? (
                routerBalance ? (
                  <MemoryBalance router layout="popover" {...routerBalance} />
                ) : (
                  <p className="px-3 py-2 text-sm text-muted-foreground">{gt`Balance unavailable`}</p>
                )
              ) : windows.length > 0 || creditBalance !== undefined ? (
                <dl>
                  {quotas.map((quota) => (
                    <QuotaWindow
                      key={`${quota.window.kind}:${quota.window.id}`}
                      quota={quota}
                      now={now}
                    />
                  ))}
                  {creditBalance !== undefined ? (
                    <div className="flex items-baseline justify-between gap-3 px-3 py-2 text-sm">
                      <dt>{gt`Credits`}</dt>
                      <dd className="tabular-nums">{creditBalance}</dd>
                    </div>
                  ) : null}
                </dl>
              ) : (
                <p className="px-3 py-2 text-sm text-muted-foreground">
                  {apiAuth
                    ? gt({ context: "PAC sidebar: API key billing, no plan limits" })`Pay as you go`
                    : gt({
                        context: "PAC sidebar: the provider reports no plan limits",
                      })`Usage unavailable`}
                </p>
              )}
            </div>
            <PopoverClose
              render={
                <button
                  type="button"
                  className="mt-1 flex min-h-9 w-full items-center rounded-lg px-3 text-left text-sm font-medium outline-none hover:bg-accent focus-visible:bg-accent pointer-coarse:min-h-11"
                />
              }
              onClick={props.onManage}
            >
              {gt`Manage usage`}
            </PopoverClose>
          </div>
        </PopoverPopup>
      </Popover>
      <TooltipPopup side={rail ? "right" : "top"} variant={rail ? "rail" : "default"}>
        {pacli && creditLeft !== undefined ? (
          <>
            {" "}
            {providerLabel} · {gt`${{ remaining: Math.round(creditLeft) }}% left`}
          </>
        ) : rail && rings.length > 0 ? (
          rings.map(({ window, isWeekly, isFiveHour, remaining }) => (
            <div key={window.id} className="tabular-nums">
              {isWeekly
                ? gt({ context: "PAC sidebar: the plan's weekly usage window" })`Weekly limit`
                : isFiveHour
                  ? gt({ context: "PAC sidebar: the plan's 5-hour usage window" })`5-hour limit`
                  : window.label}
              {" · "}
              {gt`${{ remaining }}% left`}
            </div>
          ))
        ) : (
          triggerLabel
        )}
      </TooltipPopup>
    </Tooltip>
  );
}
