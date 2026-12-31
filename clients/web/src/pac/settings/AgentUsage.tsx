import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { refreshUsageLimits } from "@t3tools/client-runtime/state/usage";

import { resetCountdown } from "@t3tools/shared/usageLimits";
import { formatResetsIn } from "@t3tools/shared/usageLimitsCopy";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  ExternalLinkIcon,
  ChevronRightIcon,
  Clock3Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useState, useEffect, useEffectEvent } from "react";
import { ProviderSettingsPanel } from "~/components/settings/ProviderSettingsPanel";
import { ResetCredits } from "~/components/usage/UsageLimits";
import { UsageLimitsPooled } from "~/components/usage/UsageLimitsPooled";
import { UsageAccessDialog } from "~/components/usage/UsageAccessDialog";
import { useAgentClock, useAgentOverview } from "./useAgentOverview";
import { DefaultNotice } from "./AgentConnections";
import { ensureLocalApi } from "~/localApi";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import * as Equal from "effect/Equal";
import { useManagedPolicy } from "~/state/managedPolicy";
import { PacRouterUsage } from "../memory/PacRouterUsage";
import { isPacliProvider } from "../pacli.logic";
import { agentBilling, agentIdentity, remainingLabel, usageWindowName } from "./agentBilling.logic";
import {
  accountUsage,
  currentLimitPresentations,
  orderIntervals,
  type UsageInterval,
} from "./agentUsage.logic";
import { agentLabel, agentLink } from "./agentTargets.logic";
import { harnessState } from "./data.logic";
import { AgentRefreshButton } from "./AgentActions";
import { PacProviderView } from "./controlsContext";
import {
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  CollapsibleSettingsBlock,
} from "./ui";

interface UsageProps {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly providers: readonly ServerProvider[];
  readonly detail: string;
}

function ResetSchedule({
  intervals,
  now,
  open,
}: {
  readonly intervals: readonly UsageInterval[];
  readonly now: number;
  readonly open: ((provider: ServerProvider) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useAgentClock();
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? intervals : intervals.slice(0, 6);
  return (
    <div className="@container">
      <ol className="m-0 list-none p-0">
        {visible.map(
          ({ key, account, connection, window, instance, sharedSignIn, linkedConnection }, i) => {
            const label = usageWindowName(window, m);
            const remaining = Math.max(0, Math.min(100, 100 - window.usedPercent));
            const rounded = remainingLabel(window);
            const countdown = resetCountdown(window, now);
            const minutes = countdown?.kind === "in" ? Math.floor(countdown.ms / 60_000) : 0;
            const whole =
              minutes >= 1440 && minutes % 1440 < 60
                ? gt`${{ days: Math.floor(minutes / 1440) }}d`
                : minutes > 0 && minutes < 1440 && minutes % 60 === 0
                  ? gt`${{ hours: minutes / 60 }}h`
                  : null;
            const until = whole
              ? gt`resets in ${{ duration: whole }}`
              : formatResetsIn(window, now, m);
            const scope = (window.modelIds?.length ? window.modelIds : window.providerIds)?.join(
              " · ",
            );
            const next = window.resetsAt && format(window.resetsAt, now);
            const scarce = remaining <= 20;
            const plan = instance ? agentBilling(instance, m) : undefined;
            const link = instance ?? linkedConnection;
            const display =
              open && link ? (
                <button
                  type="button"
                  onClick={() => open(link)}
                  aria-label={gt`${{ name: account }} · ${{ period: label }}`}
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded text-left font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-11"
                >
                  <span className="min-w-0 wrap-anywhere">{connection}</span>
                  <ChevronRightIcon className="size-3 shrink-0 text-muted-foreground" />
                </button>
              ) : open || !instance ? (
                <span className="min-w-0 font-medium wrap-anywhere">{account}</span>
              ) : null;
            const title = `${label} · ${account}`;
            return (
              <li
                key={key}
                className="grid min-w-0 grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-x-3 @min-[35rem]:grid-cols-[1.25rem_minmax(8rem,0.72fr)_minmax(0,2.3fr)]"
              >
                <span aria-hidden="true" className="relative flex h-full justify-center">
                  <span
                    className={cn(
                      "absolute w-px bg-foreground/10",
                      i === 0 ? "top-6" : "top-0",
                      i === visible.length - 1 ? "h-6 bottom-auto" : "bottom-0",
                      visible.length === 1 && "hidden",
                    )}
                  />
                  <span
                    className={cn(
                      "z-1 mt-[1.25rem] size-2 rounded-full ring-4 ring-background",
                      scarce ? "bg-pac-warn" : next ? "bg-pac-ok" : "bg-pac-dim",
                    )}
                  />
                </span>
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 pt-3.5 text-pac-sm leading-5 text-muted-foreground @min-[35rem]:flex-col">
                  <time
                    dateTime={window.resetsAt}
                    className="text-sm font-medium tabular-nums text-foreground"
                  >
                    {next || gt`Reset time unknown`}
                  </time>
                  {until && <span>{until}</span>}
                </div>
                <div className="col-start-2 flex min-w-0 flex-col gap-1.5 pb-3 pt-1 @min-[35rem]:col-start-3 @min-[35rem]:pt-3.5">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-sm">
                    <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1 leading-5">
                      {display}
                      <span
                        className={cn(
                          "wrap-anywhere",
                          display ? "text-pac-sm text-muted-foreground" : "font-medium",
                        )}
                      >
                        {[
                          display && plan?.kind === "subscription" ? plan.detail : null,
                          sharedSignIn ? gt`Shared sign-in` : null,
                          label,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </div>
                    <span
                      className={cn(
                        "shrink-0 text-pac-sm font-medium tabular-nums",
                        scarce && "text-pac-warn-text",
                      )}
                    >
                      {window.usedPercent >= 100
                        ? gt`Limit reached`
                        : gt`${{ remaining: rounded }}% left`}
                    </span>
                  </div>
                  <div
                    role="meter"
                    aria-label={title}
                    aria-valuenow={remaining}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuetext={gt`${{ remaining: rounded }}% left`}
                    className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-foreground/[0.075]"
                  >
                    <div
                      className={cn("h-full rounded-full", scarce ? "bg-pac-warn" : "bg-pac-ok/75")}
                      style={{ width: `${remaining}%` }}
                    />
                  </div>
                  {scope && (
                    <span className="min-w-0 text-pac-sm text-muted-foreground wrap-anywhere">
                      {scope}
                    </span>
                  )}
                </div>
              </li>
            );
          },
        )}
      </ol>
      {intervals.length > 6 && (
        <PillButton tone="ghost" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>
          {expanded ? gt`Show less` : gt`Show all limits (${{ count: intervals.length }})`}
        </PillButton>
      )}
    </div>
  );
}

function BillingSource({
  provider,
  focused,
  environmentId,
  computer,
  providers,
}: Omit<UsageProps, "detail"> & { readonly provider: ServerProvider; readonly focused?: boolean }) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const policy = useManagedPolicy(environmentId);
  const editable = canManage && isManagedDriverAllowed(policy, provider.driver);
  const [access, setAccess] = useState<ServerProvider | null>(null);
  const billing = agentBilling(provider, m);
  const name = agentLabel(provider, providers);
  const status = harnessState(provider);
  const limits = provider.usageLimits;
  const signedOut = status === "signed-out";
  const needsAccess =
    status === "ready" &&
    limits?.needsUsageAccess &&
    editable &&
    billing.kind !== "unknown-route" &&
    billing.kind !== "gateway";
  const external =
    status === "ready" &&
    limits?.externalUsage &&
    billing.kind !== "unknown-route" &&
    billing.kind !== "gateway" &&
    /^https:\/\//i.test(limits.externalUsage.url)
      ? limits.externalUsage
      : null;
  const perModel = billing.kind === "per-model";
  const to = (where: string) =>
    void navigate(agentLink(environmentId, `${where}/${provider.instanceId}`));
  const explanation = () => {
    if (signedOut) return gt`Sign in to see this account’s usage when supported.`;
    if (status !== "ready") return gt`Check the connection before reading usage.`;
    if (billing.kind === "unknown-route")
      return gt`PAC could not verify the request destination. Check the configuration and refresh before using this connection as the default.`;
    if (billing.kind === "gateway")
      return gt`Check the gateway for charges. The local login’s limits may not apply.`;
    if (limits?.needsUsageAccess) return gt`Usage access required`;
    if (perModel)
      return gt`Each model can use a different provider. Check billing with that provider.`;
    if (billing.kind === "api")
      return gt`Usage is billed by the API provider. See its statement for charges.`;
    if (limits?.unavailable?.reason === "probeFailed" && !external)
      return gt`Could not read usage. Refresh to try again.`;
    if (limits?.zeroSpendCap) return gt`Spending limit is zero`;
    if (external) return gt`View usage at the provider.`;
    if (limits?.creditBalance) return gt`Credit balance · ${{ amount: limits.creditBalance }}`;
    return gt`Usage not reported`;
  };
  const showModels = perModel && status === "ready";
  const detail = [
    billing.kind === "unknown-route" ? null : billing.label,
    billing.detail,
    agentIdentity(provider),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <>
      <SettingsLine
        title={
          focused ? (
            detail || gt`Billing and access`
          ) : (
            <span className="inline-flex flex-wrap items-baseline gap-x-2">
              <span>{name}</span>
              <span className="font-normal text-pac-sm text-muted-foreground">{detail}</span>
            </span>
          )
        }
        description={explanation()}
        control={
          <>
            {showModels && (
              <PillButton tone="ghost" onClick={() => to("models")}>
                {gt`Manage models`}
              </PillButton>
            )}
            {needsAccess ? (
              <PillButton onClick={() => setAccess(provider)}>{gt`Review access`}</PillButton>
            ) : external ? (
              <PillButton onClick={() => void ensureLocalApi().shell.openExternal(external.url)}>
                {gt`View at provider`}
                <ExternalLinkIcon />
              </PillButton>
            ) : !showModels && (!focused || (signedOut && editable)) ? (
              <PillButton
                tone="ghost"
                onClick={() => to(signedOut && editable ? "tools" : "manage")}
              >
                {signedOut && editable ? gt`Sign in` : gt`Connection details`}
              </PillButton>
            ) : null}
          </>
        }
      />
      {access && needsAccess && (
        <UsageAccessDialog
          title={[gt`Usage access`, computer].join(" · ")}
          description={gt`PAC will read the data below to show usage. It may include activity outside PAC on this computer.`}
          onOpenChange={(open) => {
            if (!open) setAccess(null);
          }}
          canSave={() => {
            const live = readEnvironment(environmentId);
            const current = readEnvironmentProviders(environmentId)?.find(
              (item) => item.instanceId === access.instanceId,
            );
            return (
              !!current &&
              live?.connection.phase === "connected" &&
              readEnvironmentScope(environmentId, AuthProvidersManageScope) &&
              isManagedDriverAllowed(live.serverConfig?.managedPolicy, current.driver) &&
              current.driver === access.driver &&
              harnessState(current) === "ready" &&
              current.usageLimits?.needsUsageAccess === true &&
              Equal.equals(current.auth, access.auth)
            );
          }}
          prompts={[
            {
              environmentId,
              environmentLabel: computer,
              instanceId: provider.instanceId,
              driver: provider.driver,
            },
          ]}
        />
      )}
    </>
  );
}

export function AgentUsage({ environmentId, computer, providers, detail }: UsageProps) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const { defaults, now } = useAgentOverview(environmentId, providers);
  const primary = defaults.details(defaults.primary);
  const sources = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.usageLimitSources,
  );
  const selected = providers.find(
    (item) => item.instanceId === detail && item.enabled && item.status !== "disabled",
  );
  const usage = accountUsage(environmentId, computer, providers, sources ?? [], selected, m);
  const { current, expired } = orderIntervals(usage.intervals, now);
  const [refreshing, setRefreshing] = useState(false);
  const [failed, setFailed] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const mayRefresh = () =>
    readEnvironmentScope(environmentId, AuthOrchestrationReadScope) &&
    readEnvironment(environmentId)?.connection.phase === "connected";
  const request = async (automatic: boolean) => {
    if (refreshing || !mayRefresh()) return;
    return refreshUsageLimits(
      environmentId,
      // A manual retry can wait behind an automatic read. Recheck the grant after that wait.
      async () =>
        mayRefresh()
          ? refresh({ environmentId, input: { limitsOnly: true, fresh: !automatic } })
          : undefined,
      automatic,
    );
  };
  const run = (automatic = false) =>
    request(automatic).then(
      (result) => {
        if (result) setFailed(result._tag === "Failure");
      },
      () => setFailed(true),
    );
  const initialRead = useEffectEvent(() => {
    if (!detail || selected) void run(true);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh the active computer on entry, sharing the existing five-minute provider throttle.
  useEffect(() => {
    if (canRead) initialRead();
  }, [canRead]);
  const back = () => void navigate(agentLink(environmentId, "usage"));
  const failedSources = usage.sources.filter(
    (item) =>
      item.error ||
      item.unreadProviders?.length ||
      item.accounts.some((account) => account.usageLimits.unavailable?.reason === "probeFailed"),
  );
  const billingFirst = !selected && !current.length && !expired.length && usage.other.length > 0;
  const billingSources = usage.other.map((item) => (
    <BillingSource
      key={item.instanceId}
      provider={item}
      providers={providers}
      environmentId={environmentId}
      computer={computer}
      focused={!!selected}
    />
  ));
  const hasRouter = selected ? isPacliProvider(selected) : usage.connections.some(isPacliProvider);
  if (detail && !selected)
    return (
      <SettingsLine
        title={gt`This Agent is unavailable on this computer.`}
        control={<PillButton onClick={back}>{gt`All connections`}</PillButton>}
      />
    );
  return (
    <>
      {selected && (
        <div className="flex min-w-0 items-center justify-between gap-2 flex-wrap">
          <PillButton tone="ghost" onClick={back}>
            <ArrowLeftIcon />
            {gt`All connections`}
          </PillButton>
          <PillButton
            onClick={() => void navigate(agentLink(environmentId, `manage/${selected.instanceId}`))}
          >{gt`Connection details`}</PillButton>
        </div>
      )}
      {primary?.limited && (!selected || selected.instanceId === primary.value.instanceId) && (
        <DefaultNotice defaults={defaults} environmentId={environmentId} />
      )}
      <SettingsBlock
        title={
          selected
            ? agentLabel(selected, providers)
            : billingFirst
              ? gt`Billing and access`
              : gt`Limits and resets`
        }
        action={
          <>
            {canRead && (
              <AgentRefreshButton
                onRefresh={() => {
                  setRefreshing(true);
                  void run().finally(() => setRefreshing(false));
                }}
                refreshing={refreshing}
                disabled={false}
                label={gt`Refresh usage`}
              />
            )}
            <PillButton onClick={() => void navigate({ to: "/usage" })}>
              <T>All usage details</T>
              <ArrowUpRightIcon />
            </PillButton>
          </>
        }
      >
        {(billingFirst || selected) && billingSources}
        {selected && !usage.other.length && (
          <SettingsNote>
            {[
              agentIdentity(selected),
              agentBilling(selected, m).label,
              agentBilling(selected, m).detail,
            ]
              .filter(Boolean)
              .join(" · ")}
          </SettingsNote>
        )}
        {(failed || failedSources.length > 0) && (
          <div
            role="alert"
            className="mt-1 flex flex-wrap items-center gap-2 text-pac-sm text-pac-warn-text"
          >
            <TriangleAlertIcon className="size-4 shrink-0" />
            <span className="min-w-[min(100%,12rem)] flex-1 wrap-anywhere">
              {failedSources.length > 0 && (
                <strong className="font-medium">
                  {failedSources.map((item) => item.label).join(" · ")} ·{" "}
                </strong>
              )}
              {gt`Some usage sources could not be refreshed. Check the connection and try again.`}
            </span>
            {failedSources.length > 0 && (
              <PillButton
                tone="ghost"
                onClick={() =>
                  void navigate({
                    ...agentLink(environmentId, "usage"),
                    hash: "usage-providers",
                    hashScrollIntoView: false,
                  })
                }
              >
                {gt`Usage sources`}
                <ChevronRightIcon />
              </PillButton>
            )}
          </div>
        )}
        {current.length > 0 && (
          <>
            <ResetSchedule
              intervals={current}
              now={now}
              open={
                selected
                  ? undefined
                  : (item) => void navigate(agentLink(environmentId, `usage/${item.instanceId}`))
              }
            />
            {!selected && (
              <SettingsNote>{gt`Sorted by the next reset. Shared limits are counted once. Each bar shows what remains in that window.`}</SettingsNote>
            )}
          </>
        )}
        {expired.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 py-2 text-pac-sm text-muted-foreground">
            <Clock3Icon className="size-4" />
            <span className="min-w-0 flex-1 wrap-anywhere">{gt`Reset time passed for ${{ names: [...new Set(expired.map((entry) => entry.account))].join(" · ") }}. Refresh to see the new limit.`}</span>
          </div>
        )}
        {!current.length &&
          !expired.length &&
          !selected &&
          !billingFirst &&
          !failed &&
          !failedSources.length && (
            <SettingsNote>{gt`No reset times or subscription limits have been reported for this computer.`}</SettingsNote>
          )}
        {usage.accounts.map((account) =>
          account.redeem && account.limits.resetCredits?.availableCount ? (
            <div
              key={account.key}
              className="mt-3 flex flex-wrap items-center justify-between gap-2 text-pac-sm"
            >
              <span className="font-medium">
                {account.displayName ?? account.sourceLabel ?? account.driver}
              </span>
              <ResetCredits
                environmentId={environmentId}
                input={account.redeem.input}
                credits={account.limits.resetCredits}
                now={now}
              />
            </div>
          ) : null,
        )}
      </SettingsBlock>

      {!selected && !billingFirst && !!usage.other.length && (
        <SettingsBlock title={gt`Billing and access`}>{billingSources}</SettingsBlock>
      )}
      {(!selected || hasRouter) && (
        <PacRouterUsage
          pooled
          renderUnavailable={(content) => {
            if (!content)
              return hasRouter ? <SettingsNote>{gt`Balance unavailable`}</SettingsNote> : null;
            if (hasRouter) return content;
            return (
              <CollapsibleSettingsBlock title={gt`Shared PAC credit`}>
                {content}
              </CollapsibleSettingsBlock>
            );
          }}
        />
      )}
      {!selected && (
        <>
          {current.length > 0 && (
            <CollapsibleSettingsBlock
              title={gt`Combined limits and pace`}
              description={gt`Compare accounts, check consumption against elapsed time and inspect each source.`}
            >
              <UsageLimitsPooled
                presentations={
                  expired.length
                    ? currentLimitPresentations(usage.presentations, now)
                    : usage.presentations
                }
                now={now}
                hideEmpty
              />
            </CollapsibleSettingsBlock>
          )}
          <SettingsLine
            title={gt`When a limit is reached`}
            control={
              <PillButton
                onClick={() =>
                  void navigate({
                    ...agentLink(environmentId, "defaults/threads"),
                    hash: "auto-resume-limited-threads",
                    hashScrollIntoView: false,
                  })
                }
              >
                <T>Set auto-resume</T>
              </PillButton>
            }
          />
          <CollapsibleSettingsBlock
            revealTarget="usage-providers"
            title={gt`Usage sources`}
            description={gt`Connect a hub or HTTP source to read additional limits.`}
          >
            <PacProviderView value="usage">
              <ProviderSettingsPanel environmentId={environmentId} scoped />
            </PacProviderView>
          </CollapsibleSettingsBlock>
        </>
      )}
    </>
  );
}
