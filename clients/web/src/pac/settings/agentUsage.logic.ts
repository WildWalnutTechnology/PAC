import type {
  EnvironmentId,
  ServerProvider,
  ServerProviderUsageWindow,
  UsageLimitSourceSnapshots,
} from "@t3tools/contracts";
import {
  collectHttpQuotaSources,
  collectLimitAccounts,
  hubRoutes,
  instanceHubs,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import type { MessageResolver } from "~/i18n/messages";
import { isPacliProvider } from "../pacli.logic";
import { agentBilling, agentIdentity, maskedAgentEmail, sharedLogins } from "./agentBilling.logic";
import { agentLabel } from "./agentTargets.logic";
import { harnessState } from "./data.logic";

export interface UsageInterval {
  readonly key: string;
  readonly account: string;
  readonly connection: string;
  readonly sharedSignIn?: boolean;
  // An external budget can link to a connection without acquiring its plan or redemption rights.
  readonly linkedConnection?: ServerProvider | undefined;
  readonly window: ServerProviderUsageWindow;
  readonly checkedAt: string;
  readonly instance?: ServerProvider | undefined;
}

export function accountUsage(
  environmentId: EnvironmentId,
  computer: string,
  providers: readonly ServerProvider[],
  sources: UsageLimitSourceSnapshots,
  selected: ServerProvider | undefined,
  resolve: MessageResolver,
) {
  const connections = (selected ? [selected] : providers).filter(
    (item) => item.enabled && item.status !== "disabled",
  );
  // A CLI can still return the local login's limits while sending requests through a gateway.
  const native = connections.filter((item) => {
    const kind = agentBilling(item, resolve).kind;
    return (
      item.auth.status === "authenticated" &&
      !isPacliProvider(item) &&
      kind !== "gateway" &&
      kind !== "unknown-route" &&
      !item.usageLimits?.needsUsageAccess
    );
  });
  const hubs = selected ? instanceHubs(selected, sources) : sources;
  const relevant = selected
    ? sources.flatMap((source) => {
        const quotaAccounts = source.quotaAccounts?.filter(
          (item) => item.providerInstanceId === selected.instanceId,
        );
        if (hubs.includes(source))
          return [
            {
              ...source,
              accounts: source.accounts.filter(hubRoutes(hubs, selected.driver, null)),
              quotaAccounts,
            },
          ];
        return quotaAccounts?.length ? [{ ...source, accounts: [], quotaAccounts }] : [];
      })
    : sources;
  const presentations: LimitPresentations = new Map([
    [
      environmentId,
      {
        entry: { target: { label: computer } },
        serverConfig: { providers: native, usageLimitSources: relevant },
      },
    ],
  ]);
  const accounts = collectLimitAccounts(presentations);
  const names = new Map(native.map((item) => [item.instanceId, item]));
  const intervals: UsageInterval[] = accounts.flatMap((account, index) => {
    const instance = account.namedBy ? names.get(account.namedBy.instanceId) : undefined;
    const label = instance
      ? [agentLabel(instance, providers), agentIdentity(instance)]
      : [
          account.displayName || account.sourceLabel || account.driver,
          maskedAgentEmail(account.email),
        ];
    return account.limits.windows.map((window) => ({
      key: JSON.stringify([index, window.id]),
      account: label.filter(Boolean).join(" · "),
      connection: label[0] ?? account.driver,
      sharedSignIn: !!instance && sharedLogins(instance, providers).length > 1,
      instance,
      window,
      checkedAt: account.limits.checkedAt,
    }));
  });
  for (const source of collectHttpQuotaSources(presentations)) {
    for (const entry of source.quotaAccounts ?? []) {
      const linkedConnection = connections.find(
        (item) => item.instanceId === entry.providerInstanceId,
      );
      const account = [source.label, entry.label].filter(Boolean).join(" · ");
      for (const window of entry.windows) {
        intervals.push({
          key: JSON.stringify([source.key, entry.id, window.id]),
          account,
          connection: account,
          linkedConnection,
          window,
          checkedAt: source.checkedAt,
        });
      }
    }
  }
  const other = connections.filter((provider) => {
    if (isPacliProvider(provider) && !provider.auth.endpoint && !provider.auth.endpointUnknown)
      return false;
    const state = harnessState(provider);
    if (
      state === "not-installed" ||
      state === "checking" ||
      (state === "unknown" &&
        provider.status === "ready" &&
        !provider.setup?.canAuthenticate &&
        !provider.usageLimits)
    )
      return !!selected;
    if (!native.includes(provider)) return true;
    const limits = provider.usageLimits;
    return (
      !limits?.windows.length ||
      !!limits.externalUsage ||
      !!limits.unavailable ||
      !!limits.creditBalance ||
      !!limits.zeroSpendCap ||
      agentBilling(provider, resolve).kind === "api"
    );
  });
  return { presentations, accounts, intervals, other, connections, sources: relevant };
}

function resetTime(window: ServerProviderUsageWindow) {
  const at = window.resetsAt ? Date.parse(window.resetsAt) : NaN;
  return Number.isFinite(at) ? at : Infinity;
}

// The compact schedule and the optional pooled view must agree after a reset.
// Filter only the presentation. The snapshot still drives retries and reset notices.
export function currentLimitPresentations(
  presentations: LimitPresentations,
  now: number,
): LimitPresentations {
  const live = (window: ServerProviderUsageWindow) => resetTime(window) > now;
  const current: LimitPresentations = new Map(
    [...presentations].map(([id, { entry, serverConfig }]) => [
      id,
      {
        entry,
        serverConfig: serverConfig && {
          providers: serverConfig.providers.map((provider) =>
            provider.usageLimits
              ? {
                  ...provider,
                  usageLimits: {
                    ...provider.usageLimits,
                    windows: provider.usageLimits.windows.filter(live),
                  },
                }
              : provider,
          ),
          usageLimitSources: serverConfig.usageLimitSources?.map((source) => ({
            ...source,
            accounts: source.accounts.map((account) => ({
              ...account,
              usageLimits: {
                ...account.usageLimits,
                windows: account.usageLimits.windows.filter(live),
              },
            })),
            quotaAccounts: source.quotaAccounts?.flatMap((account) => {
              const windows = account.windows.filter(live);
              return windows.length ? [{ ...account, windows }] : [];
            }),
          })),
        },
      },
    ]),
  );
  return current;
}

export function orderIntervals(intervals: readonly UsageInterval[], now: number) {
  const current: UsageInterval[] = [];
  const expired: UsageInterval[] = [];
  for (const item of intervals) {
    if (resetTime(item.window) <= now) expired.push(item);
    else current.push(item);
  }
  return { current: current.sort((a, b) => resetTime(a.window) - resetTime(b.window)), expired };
}
