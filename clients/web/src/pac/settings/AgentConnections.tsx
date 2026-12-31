import { useNavigate } from "@tanstack/react-router";
import {
  type EnvironmentId,
  isManagedDriverAllowed,
  type ServerProvider,
} from "@t3tools/contracts";
import { remainingPercent } from "@t3tools/shared/usageLimits";
import { T, useGT, useLocale, useMessages, plural, part } from "gt-react";
import { creditFormats } from "../creditFormatting";
import {
  ChartNoAxesColumnIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleHelpIcon,
  EllipsisIcon,
  KeyRoundIcon,
  LayersIcon,
  PlusIcon,
  Settings2Icon,
  TriangleAlertIcon,
  UserRoundIcon,
  WalletIcon,
  WrenchIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { useSettingsSearchTarget } from "~/components/settings/settingsLayout";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "~/components/ui/menu";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { cn } from "~/lib/utils";
import { creditSummary } from "../memory/MemoryBalance";
import { useRouterBalance } from "../memory/PacRouterUsage";
import { agentLabel, agentLink } from "./agentTargets.logic";
import {
  agentBilling,
  agentCheckFailure,
  agentIdentity,
  agentProblem,
  agentTool,
  connectionName,
  representativeWindow,
  remainingLabel,
  usageWindowName,
  sharedLogins,
} from "./agentBilling.logic";
import { hasHarnessUpdate, type HarnessUpdateRow } from "./harnessUpdates.logic";
import { billable, defaultDescription } from "./AgentDefaultConfirm";
import { type AgentDefaults } from "./agentDefault.logic";
import { MiniBadge, PillButton, StatusDot } from "./ui";
import { HarnessLoginStatus } from "../harness/HarnessSignIn";
import { isPacliProvider } from "../pacli.logic";
import { useAgentClock, type useAgentOverview } from "./useAgentOverview";

const hit =
  "min-w-0 min-h-11 rounded-lg text-left outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus";
const sub = "text-pac-sm text-muted-foreground leading-5 pointer-coarse:text-sm";

export function AgentBadge({
  provider,
  defaults,
}: {
  readonly provider: ServerProvider;
  readonly defaults: AgentDefaults;
}) {
  const gt = useGT();
  const primary = defaults.primary?.instanceId === provider.instanceId;
  const fallback = defaults.fallback?.instanceId === provider.instanceId;
  const label = primary
    ? defaults.settings.defaultModelSelection
      ? gt`Default`
      : gt`Automatic`
    : fallback
      ? gt`Fallback`
      : null;
  return label ? (
    <MiniBadge className="min-h-4 rounded-md border-0 px-1.5 py-0.5 text-2xs">{label}</MiniBadge>
  ) : null;
}

function QuotaRing({ percent }: { readonly percent: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={cn("size-6 shrink-0", percent <= 20 ? "text-pac-warn" : "text-pac-ok/80")}
      aria-hidden="true"
    >
      <circle
        cx="12"
        cy="12"
        r="10"
        fill="none"
        stroke="currentColor"
        className="text-foreground/10"
        strokeWidth="3"
      />
      <circle
        cx="12"
        cy="12"
        r="10"
        fill="none"
        stroke="currentColor"
        strokeWidth="3"
        pathLength="100"
        strokeDasharray={`${percent} 100`}
        transform="rotate(-90 12 12)"
      />
    </svg>
  );
}

function Brief({
  title,
  detail,
  icon,
}: {
  readonly title: string;
  readonly detail: string;
  readonly icon: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-muted-foreground">
      {icon}
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="text-foreground text-sm leading-5 font-medium tabular-nums wrap-anywhere">
          {title}
        </span>
        {detail && <span className={cn(sub, "wrap-anywhere")}>{detail}</span>}
      </span>
    </span>
  );
}

function CreditBrief() {
  const gt = useGT();
  const { formatCredit } = creditFormats(useLocale());
  const resource = useRouterBalance(true)?.resource;
  const credit = resource && creditSummary(resource);
  const amount = credit?.balance.remainingUsd;
  return (
    <Brief
      icon={<WalletIcon className="size-5 shrink-0" />}
      title={
        amount !== undefined
          ? gt`Balance ${{ amount: formatCredit(amount) }}`
          : resource?.loading
            ? gt`Checking…`
            : gt`Balance unavailable`
      }
      detail={gt`Shared PAC credit`}
    />
  );
}

function QuotaBrief({
  provider,
  now,
  model,
}: {
  readonly provider: ServerProvider;
  readonly now: number;
  readonly model?: string | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const format = useAgentClock();
  const billing = agentBilling(provider, m, model);
  const limits = provider.usageLimits;
  const window = representativeWindow(provider, now, model);
  const alert = <CircleHelpIcon className="size-5 shrink-0" />;
  if (billing.kind === "pac") return <CreditBrief />;
  if (billing.kind === "gateway")
    return (
      <Brief
        title={billing.label}
        detail={gt`Billing details`}
        icon={<KeyRoundIcon className="size-5 shrink-0" />}
      />
    );
  if (limits?.needsUsageAccess)
    return <Brief title={gt`Usage access required`} detail={gt`Review access`} icon={alert} />;
  if (limits?.unavailable?.reason === "probeFailed")
    return <Brief title={gt`Could not read usage`} detail={gt`Try again`} icon={alert} />;
  if (window) {
    const remaining = remainingPercent(window);
    const resets = window.resetsAt ? gt`Resets ${{ resetsAt: format(window.resetsAt, now) }}` : "";
    return (
      <Brief
        title={gt`${{ period: usageWindowName(window, m) }} · ${{ remaining: remainingLabel(window) }}% left`}
        detail={
          billing.kind === "subscription" && billing.detail
            ? billing.detail
            : resets || billing.detail
        }
        icon={<QuotaRing percent={remaining} />}
      />
    );
  }
  if (
    limits?.windows.length &&
    limits.windows.every((entry) => entry.resetsAt && Date.parse(entry.resetsAt) <= now)
  )
    return <Brief title={gt`Refresh usage`} detail={gt`Reset time passed`} icon={alert} />;
  if (limits?.zeroSpendCap)
    return <Brief title={gt`Spending limit is zero`} detail={billing.detail} icon={alert} />;
  if (limits?.creditBalance)
    return (
      <Brief
        title={limits.creditBalance}
        detail={billing.detail}
        icon={<WalletIcon className="size-5 shrink-0" />}
      />
    );
  if (billing.kind === "api" || billing.kind === "per-model")
    return (
      <Brief
        title={billing.label}
        detail={gt`Billing details`}
        icon={<KeyRoundIcon className="size-5 shrink-0" />}
      />
    );
  return (
    <Brief
      icon={<UserRoundIcon className="size-5 shrink-0" />}
      title={limits?.externalUsage ? gt`View at provider` : gt`Usage not reported`}
      detail={billing.detail || gt`Billing details`}
    />
  );
}

function useProblemLabels() {
  const gt = useGT();
  return {
    "signed-out": [gt`Not signed in`, gt`Sign in`],
    "not-installed": [gt`Not installed`, gt`Install`],
    checking: [gt`Checking…`, gt`Checking…`],
    unknown: [gt`Sign-in not verified`, gt`Check setup`],
    disabled: [gt`Not enabled`, gt`Enable`],
    error: [gt`Agent unavailable`, gt`Check installation`],
    route: [gt`Check request destination`, gt`Check setup`],
    limit: [gt`Limit reached`, gt`View usage`],
    stale: [gt`Previous model list`, gt`Refresh models`],
    empty: [gt`No models reported`, gt`Manage models`],
  } as const;
}

interface RowProps extends ReturnType<typeof useAgentOverview> {
  readonly provider: ServerProvider;
  readonly members: readonly ServerProvider[];
  readonly providers: readonly ServerProvider[];
  readonly environmentId: EnvironmentId;
  readonly update?: HarnessUpdateRow | undefined;
  readonly canManage: boolean;
  readonly expanded: boolean;
  readonly onSetup: () => void;
}

function AccountLinks({
  row,
  add,
}: {
  readonly row: RowProps;
  readonly add: (() => void) | undefined;
}) {
  const { provider, providers, members, now, defaults, environmentId } = row;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const billing = agentBilling(provider, m);
  const identity = agentIdentity(provider);
  const nameOrMethod = connectionName(provider, billing);
  const showSource =
    nameOrMethod === billing.label &&
    (billing.kind === "per-model" || billing.kind === "api" || billing.kind === "gateway");
  const title = showSource ? gt`Connection details` : nameOrMethod;
  const detail =
    billing.endpoint ||
    identity ||
    (showSource || billing.kind === "per-model" || billing.kind === "api"
      ? billing.detail
      : title !== billing.label
        ? billing.label
        : billing.detail || agentLabel(provider, providers));
  const labels = useProblemLabels();
  const multi = members.length > 1;
  const shared = sharedLogins(provider, members).length;
  const show = (item: ServerProvider) =>
    void navigate(agentLink(environmentId, `manage/${item.instanceId}`));
  const summary = (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
        <span className="min-w-0 text-sm font-medium leading-5 wrap-anywhere">{title}</span>
        {multi && (
          <span className="inline-flex items-center gap-0.5 rounded-md bg-foreground/5 px-1.5 py-0.5 text-2xs text-muted-foreground">
            {shared === members.length
              ? gt`${{ count: members.length }} configurations`
              : gt`${{ count: members.length }} connections`}
            <ChevronDownIcon className="size-3" />
          </span>
        )}
      </span>
      {detail && <span className={cn(sub, "wrap-anywhere")}>{detail}</span>}
    </span>
  );
  const name = agentLabel(provider, providers);
  if (!multi)
    return (
      <button
        type="button"
        className={cn(hit, "px-1.5 py-1")}
        onClick={() => show(provider)}
        aria-label={gt`View connection · ${{ name }} · ${{ detail }}`}
      >
        {summary}
      </button>
    );
  return (
    <Menu>
      <MenuTrigger
        render={<button type="button" className={cn(hit, "px-1.5 py-1")} />}
        aria-label={gt`View ${{ name: agentTool(provider) }} connections (${{ count: members.length }})`}
      >
        {summary}
      </MenuTrigger>
      <MenuPopup width="content" align="start">
        <div className="w-[min(25rem,calc(100vw-3rem))]">
          {members.map((item) => {
            const service = agentBilling(item, m);
            const problem = agentProblem(
              item,
              now,
              defaults.primary?.instanceId === item.instanceId ? defaults.primary.model : undefined,
            );
            const label = agentLabel(item, providers);
            const account = agentIdentity(item);
            const window = representativeWindow(
              item,
              now,
              defaults.primary?.instanceId === item.instanceId ? defaults.primary.model : undefined,
            );
            const status = problem
              ? labels[problem][0]
              : window
                ? gt`${{ remaining: remainingLabel(window) }}% left`
                : null;
            return (
              <MenuItem key={item.instanceId} density="touch" onClick={() => show(item)}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5 py-1 wrap-anywhere">
                  <span className="flex flex-wrap items-center gap-x-2 text-sm font-medium">
                    {label}
                    <AgentBadge provider={item} defaults={defaults} />
                    {status && (
                      <span
                        className={cn(
                          "ml-auto shrink-0 text-pac-sm tabular-nums whitespace-nowrap",
                          problem || (window && remainingPercent(window) <= 20)
                            ? "text-pac-warn-text"
                            : "text-muted-foreground",
                        )}
                      >
                        {status}
                      </span>
                    )}
                  </span>
                  <span className={sub}>
                    {[
                      service.kind === "subscription"
                        ? service.detail
                        : service.label === status
                          ? null
                          : service.label,
                      service.endpoint ??
                        (service.kind === "unknown-route"
                          ? service.detail
                          : account || (service.kind === "subscription" ? null : service.detail)),
                      sharedLogins(item, members).length > 1 ? gt`Shared sign-in` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </div>
                <ChevronRightIcon aria-hidden="true" className="size-4 shrink-0" />
              </MenuItem>
            );
          })}
          {add && (
            <>
              <MenuSeparator />
              <MenuItem density="touch" onClick={add}>
                <PlusIcon />
                <T>Add connection</T>
              </MenuItem>
            </>
          )}
        </div>
      </MenuPopup>
    </Menu>
  );
}

export function AgentConnectionRow(row: RowProps) {
  const {
    provider,
    providers,
    members,
    now,
    defaults,
    environmentId,
    expanded,
    canManage,
    update,
    policy,
  } = row;
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const id = provider.instanceId;
  const target = useSettingsSearchTarget<HTMLDivElement>(`agent-${id}`);
  const name = agentLabel(provider, providers);
  const go = (section: string, hash?: string) =>
    void navigate({
      ...agentLink(environmentId, `${section}/${id}`),
      ...(hash ? { hash, hashScrollIntoView: false } : {}),
    });
  const model = defaults.primary?.instanceId === id ? defaults.primary.model : undefined;
  const problem = agentProblem(provider, now, model);
  const labels = useProblemLabels();
  const canEdit = canManage && isManagedDriverAllowed(policy, provider.driver);
  const canAdd =
    canEdit &&
    !isPacliProvider(provider) &&
    provider.driver !== "acpRegistry" &&
    provider.driver !== "grok" &&
    provider.driver !== "replay" &&
    !!providerClients.get(provider.driver);
  const allowedModels =
    !!providerClients.get(provider.driver) &&
    isManagedDriverAllowed(policy, provider.driver) &&
    provider.availability !== "unavailable";
  const total = provider.models.length;
  const count = gt`${plural({ count: total }, { one: part`${{ count: total }} model`, other: part`${{ count: total }} models` })}`;
  const updateTarget = update && hasHarnessUpdate(update) ? update.provider.instanceId : null;
  const updateAgent = () =>
    updateTarget &&
    void navigate({
      ...agentLink(environmentId, `updates/${id}`),
      hash: `agent-update-${updateTarget}`,
      hashScrollIntoView: false,
    });
  const available = members.filter(
    (item) => item.instanceId !== id && !agentProblem(item, now),
  ).length;
  const billing = agentBilling(provider, m);
  const subline =
    problem === "error" && provider.installed
      ? expanded
        ? ""
        : agentCheckFailure(provider, m)
      : problem &&
          members.length === 1 &&
          !["not-installed", "checking", "signed-out", "unknown"].includes(problem)
        ? [connectionName(provider, billing), agentIdentity(provider)].filter(Boolean).join(" · ")
        : "";
  const setup =
    problem === "signed-out" ||
    problem === "error" ||
    problem === "not-installed" ||
    problem === "unknown";
  return (
    <div
      id={`agent-${id}`}
      ref={target}
      tabIndex={-1}
      className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 gap-y-0.5 py-2 @min-[36rem]:grid-cols-[minmax(0,31fr)_minmax(0,35fr)_minmax(0,32fr)_auto] @min-[36rem]:min-h-[4.75rem] @min-[36rem]:gap-x-2"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <ProviderInstanceIcon
          driverKind={provider.driver}
          displayName={provider.displayName || agentTool(provider)}
          className="size-8 shrink-0"
        />
        <div className="flex min-w-0 flex-col">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium leading-5">
            <span className="min-w-0 wrap-anywhere">{agentTool(provider)}</span>
            <AgentBadge provider={provider} defaults={defaults} />
          </div>
          <div className="flex flex-wrap items-center gap-x-1.5">
            {allowedModels && (total > 0 || problem === "empty") && (
              <button
                type="button"
                aria-label={gt`${{ name }} · Manage models (${{ count: total }})`}
                onClick={() => go("models")}
                className={cn(
                  sub,
                  "inline-flex min-h-6 items-center gap-0.5 rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus pointer-coarse:min-h-9",
                )}
              >
                {count}
                <ChevronRightIcon className="size-3" />
              </button>
            )}
            {updateTarget && (
              <button
                type="button"
                onClick={updateAgent}
                className="text-xs text-pac-warn-text hover:underline"
              >{gt`Update available`}</button>
            )}
          </div>
        </div>
      </div>
      <div className="col-start-2 row-start-1 @min-[36rem]:col-start-4">
        <Menu>
          <MenuTrigger
            aria-label={gt`More actions for ${{ name }}`}
            render={
              <button
                type="button"
                className={cn(
                  hit,
                  "inline-flex size-10 items-center justify-center rounded-full pointer-coarse:size-11",
                )}
              />
            }
          >
            <EllipsisIcon className="size-4.5" />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem density="touch" onClick={() => go("manage")}>
              <Settings2Icon />
              <T>Account and configuration</T>
            </MenuItem>
            {allowedModels && (
              <MenuItem density="touch" onClick={() => go("models")}>
                <LayersIcon />
                <T>Manage models</T>
              </MenuItem>
            )}
            <MenuItem density="touch" onClick={() => go("usage")}>
              <ChartNoAxesColumnIcon />
              <T>Usage and billing</T>
            </MenuItem>
            {canAdd && (
              <MenuItem density="touch" onClick={() => go("add")}>
                <PlusIcon />
                <T>Add connection</T>
              </MenuItem>
            )}
            {updateTarget && (
              <MenuItem density="touch" onClick={updateAgent}>
                <WrenchIcon />
                <T>Update available</T>
              </MenuItem>
            )}
          </MenuPopup>
        </Menu>
      </div>
      <div className="col-span-2 grid min-w-0 grid-cols-1 gap-x-3 pl-9 @min-[23rem]:grid-cols-2 @min-[36rem]:col-start-2 @min-[36rem]:row-start-1 @min-[36rem]:grid-cols-[minmax(0,35fr)_minmax(0,32fr)] @min-[36rem]:gap-x-2 @min-[36rem]:pl-0">
        {(!problem || members.length > 1) && (
          <AccountLinks row={row} add={canAdd ? () => go("add") : undefined} />
        )}
        {!problem ? (
          <button
            type="button"
            className={cn(hit, "px-1.5 py-1")}
            aria-label={gt`Usage and billing · ${{ name }}`}
            onClick={() => go("usage")}
          >
            <QuotaBrief provider={provider} now={now} model={model} />
          </button>
        ) : (
          <div
            className={cn(
              "flex flex-wrap items-center justify-between gap-x-2 gap-y-1",
              members.length === 1 && "col-span-full px-1.5",
            )}
          >
            <div className="flex min-w-[min(100%,5rem)] flex-1 items-center gap-2">
              <StatusDot
                tone={problem === "error" ? "error" : problem === "checking" ? "off" : "warn"}
              />
              <span className={cn(sub, "flex flex-col wrap-anywhere")}>
                <HarnessLoginStatus environmentId={environmentId} provider={provider}>
                  {labels[problem][0]}
                </HarnessLoginStatus>
                {available > 0 ? (
                  <span>{gt`Other available connections · ${{ count: available }}`}</span>
                ) : subline && !subline.startsWith(labels[problem][0]) ? (
                  <span>{subline}</span>
                ) : null}
              </span>
            </div>
            {problem !== "checking" && (
              <PillButton
                aria-expanded={setup && canEdit ? expanded : undefined}
                onClick={() =>
                  problem === "limit"
                    ? go("usage")
                    : (problem === "empty" || problem === "stale") && allowedModels
                      ? go("models")
                      : setup && canEdit
                        ? row.onSetup()
                        : go("manage")
                }
              >
                {setup && canEdit && expanded ? (
                  gt`Close`
                ) : setup && !canEdit ? (
                  gt`Details`
                ) : (
                  <HarnessLoginStatus environmentId={environmentId} provider={provider} action>
                    {problem === "error" && provider.installed ? (
                      <T>Check connection</T>
                    ) : (
                      labels[problem][1]
                    )}
                  </HarnessLoginStatus>
                )}
              </PillButton>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export function DefaultNotice({
  defaults,
  environmentId,
}: {
  readonly defaults: AgentDefaults;
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const source = defaults.details(defaults.primary);
  const fallback = defaults.details(defaults.fallback);
  if (!source?.problem) return null;
  const warning =
    source.limited && defaults.usingFallback && fallback && !fallback.problem
      ? billable(fallback)
        ? gt`Unless you pick a model or the project overrides this choice, new chats will use ${{ target: fallback.name }} (${{ billing: [fallback.billing?.label, fallback.billing?.endpoint].filter(Boolean).join(" · ") || gt`Billing not confirmed` }}). Extra charges may apply.`
        : gt`New chats may switch to ${{ model: defaultDescription(fallback) }} if the project permits it.`
      : source.limited && !fallback
        ? gt`No fallback model is configured. Wait for a reset or choose another connection.`
        : source.limited && fallback?.problem
          ? gt`Fallback unavailable · ${{ reason: fallback.problem }}`
          : "";
  return (
    <div
      role="status"
      className="flex flex-wrap items-center gap-3 rounded-pac-card bg-foreground/[0.04] px-4 py-3"
    >
      <TriangleAlertIcon className="size-4 shrink-0 text-pac-warn-text" />
      <span className="min-w-[min(12rem,100%)] flex-1 text-pac-sm leading-5 wrap-anywhere">
        <strong className="font-medium">
          {source.name} · {source.problem}
        </strong>
        {warning && <span className="block text-muted-foreground">{warning}</span>}
      </span>
      <PillButton
        onClick={() =>
          void navigate(agentLink(environmentId, "defaults", defaults.primary?.instanceId))
        }
      >
        <T>Default and fallback</T>
      </PillButton>
    </div>
  );
}
