import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  isManagedDriverAllowed,
  isManagedSettingPath,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import { useNavigate } from "@tanstack/react-router";
import { PlusIcon, TriangleAlertIcon } from "lucide-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import { agentBrand, agentLabel, agentLink } from "./agentTargets.logic";
import { AgentRefreshButton, EnableAgent } from "./AgentActions";
import { useManagedPolicy } from "~/state/managedPolicy";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { type HarnessUpdateRow } from "./harnessUpdates.logic";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useEffectEvent, useState } from "react";

import { runtimeModeConfig, runtimeModeOptions } from "~/components/chat/runtimeModeConfig";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { AgentConnectionRow, DefaultNotice } from "./AgentConnections";
import { useAgentOverview } from "./useAgentOverview";
import { groupAgents, agentProblem } from "./agentBilling.logic";
import { isPacliProvider } from "../pacli.logic";
import {
  useScopedSettings,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";
import { cn } from "~/lib/utils";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironmentProviders } from "~/state/environments";

import { PermissionCeilingRow } from "../connection/PacNetworkSettings";
import { HarnessSignIn } from "../harness/HarnessSignIn";
import { usePacApiFor, usePacComputer } from "../usePacApi";
import { harnessState, harnessRuleSupport, modeAllowedUnder } from "./data.logic";
import type { PacSettingsPageProps } from "./index";
import {
  PillButton,
  CollapsibleSettingsBlock,
  moveGroupFocus,
  SettingsTabs,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  UpstreamRows,
} from "./ui";
import { useBridgeComputer } from "./useBridgeComputer";
import { ClaudeRules } from "./HarnessRules";

/** Agent accounts on the selected computer. A chat sign-in link still goes straight to its account. */
export default function HarnessPage(
  props: PacSettingsPageProps & {
    readonly providers: readonly ServerProvider[];
    readonly updates: readonly HarnessUpdateRow[];
    readonly onAdd: (() => void) | undefined;
  },
) {
  const navigate = useNavigate();
  const gt = useGT();
  const { computer } = usePacComputer();
  const { environment } = useSettingsScope();
  const environmentId = environment?.environmentId ?? null;
  const go = (path: string, hash?: string) =>
    void navigate({
      ...agentLink(environmentId, path),
      ...(hash ? { hash, hashScrollIntoView: false } : {}),
    });
  const api = usePacApiFor(environmentId);
  const policy = useManagedPolicy(environmentId);
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const [refreshing, setRefreshing] = useState(false);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const check = async () => {
    if (
      !environmentId ||
      refreshing ||
      !readEnvironmentScope(environmentId, AuthOrchestrationReadScope)
    )
      return;
    setRefreshing(true);
    const result = await refreshProviders({
      environmentId,
      input: { refreshModels: true, reloadSecrets: true },
    });
    setRefreshFailed(result._tag === "Failure" && !isAtomCommandInterrupted(result));
    setRefreshing(false);
  };
  const refresh = useEffectEvent(() => {
    if (environmentId) void refreshProviders({ environmentId, input: {} });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an Agent may have signed in directly on the computer since the last visit
  useEffect(() => {
    if (environmentId && api && canRead) refresh();
  }, [api, environmentId, canRead]);

  const { providers } = props;
  const overview = useAgentOverview(environmentId, providers);
  const { defaults, now } = overview;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [closed, setClosed] = useState<string | null>(null);
  const { list, disabled } = groupAgents(providers, now, defaults.primary?.instanceId, props.rest);
  const ready = list.filter(
    ({ shown }) =>
      !agentProblem(
        shown,
        now,
        shown.instanceId === defaults.primary?.instanceId ? defaults.primary.model : undefined,
      ),
  );
  const issues = list.filter((entry) => !ready.includes(entry));
  const groups = [
    { id: "ready", title: gt`Available`, items: ready },
    { id: "pending", title: gt`Needs attention`, items: issues },
  ].filter((group) => group.items.length);
  if (!groups.length) groups.push({ id: "empty", title: gt`Agents`, items: [] });
  if (!environment || !environmentId) return null;
  return (
    <>
      <DefaultNotice defaults={defaults} environmentId={environmentId} />
      {groups.map((group, index) => (
        <SettingsBlock
          key={group.id}
          id={index === 0 ? "providers" : group.id}
          title={group.title}
          action={
            index === 0 && (
              <>
                {canRead && (
                  <AgentRefreshButton
                    label={gt`Refresh status`}
                    refreshing={refreshing}
                    disabled={!canRead}
                    onRefresh={() => void check()}
                  />
                )}
                {props.onAdd && (
                  <PillButton tone="primary" onClick={props.onAdd}>
                    <PlusIcon />
                    <T>Add an Agent</T>
                  </PillButton>
                )}
              </>
            )
          }
        >
          {index === 0 && refreshFailed && (
            <p role="alert" className="py-2 text-sm text-destructive">
              <T>Could not refresh Agent status. Check the connection and try again.</T>
            </p>
          )}
          {index === 0 &&
            props.rest &&
            !providers.some((item) => item.instanceId === props.rest) && (
              <p
                role="alert"
                className="py-2 text-sm text-pac-warn-text"
              >{gt`This Agent is unavailable on this computer.`}</p>
            )}
          {group.id === "empty" && (
            <SettingsNote>{gt`Add an Agent or enable one below to connect an account.`}</SettingsNote>
          )}
          <div className="@container">
            {group.items.map(({ id, members, shown }) => {
              const state = harnessState(shown);
              const allowed = canManage && isManagedDriverAllowed(policy, shown.driver);
              const open =
                allowed &&
                state !== "ready" &&
                state !== "checking" &&
                (signingIn === shown.instanceId ||
                  (!signingIn && props.rest === shown.instanceId && closed !== props.rest));
              const update = props.updates.find(
                (item) =>
                  item.provider.instanceId === shown.instanceId ||
                  (item.shared && !isPacliProvider(shown) && item.provider.driver === shown.driver),
              );
              return (
                <div key={id} data-pac-settings-row="">
                  <AgentConnectionRow
                    {...overview}
                    provider={shown}
                    providers={providers}
                    environmentId={environmentId}
                    members={members}
                    canManage={canManage}
                    update={update}
                    expanded={open}
                    onSetup={() => {
                      setClosed(open ? shown.instanceId : props.rest);
                      setSigningIn(open ? null : shown.instanceId);
                    }}
                  />
                  {open && (
                    <div className="border-b border-foreground/6 py-3 sm:pl-11">
                      <HarnessSignIn
                        key={shown.instanceId}
                        api={api}
                        environmentId={environmentId}
                        computerLabel={computer?.label ?? environment.label}
                        provider={shown}
                        onInspect={() => go(`manage/${shown.instanceId}`)}
                        focused
                        autoStart={signingIn === shown.instanceId && state === "signed-out"}
                      />
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </SettingsBlock>
      ))}
      {disabled.length > 0 && (
        <CollapsibleSettingsBlock
          title={gt`Not enabled (${{ count: disabled.length }})`}
          forceOpen={disabled.some((item) => item.instanceId === props.rest)}
          description={gt`Enable an Agent to check installation and sign-in on this computer.`}
        >
          {disabled.map((provider) => {
            const name = agentLabel(provider, providers);
            return (
              <SettingsLine
                key={provider.instanceId}
                id={`agent-${provider.instanceId}`}
                title={name}
                leading={
                  <ProviderInstanceIcon
                    driverKind={provider.driver}
                    displayName={name}
                    className="size-7"
                  />
                }
                control={
                  <>
                    {canManage && (
                      <EnableAgent
                        provider={provider}
                        environmentId={environmentId}
                        name={name}
                        onEnabled={() => go(`manage/${provider.instanceId}`)}
                      />
                    )}
                    <PillButton
                      tone="ghost"
                      aria-label={gt`Configure ${{ name }}`}
                      onClick={() => go(`manage/${provider.instanceId}`)}
                    >
                      {canManage ? gt`Configure` : gt`Details`}
                    </PillButton>
                  </>
                }
              />
            );
          })}
        </CollapsibleSettingsBlock>
      )}
    </>
  );
}

/** 权限与审批: how freely a new session's Agent may act on this computer. */
export function HarnessPermissions({ selected }: { readonly selected?: string | undefined } = {}) {
  const gt = useGT();
  const { environment } = useSettingsScope();
  const providersByEnvironment = useEnvironmentProviders();
  const providers =
    (environment ? providersByEnvironment.get(environment.environmentId) : undefined) ?? [];
  const enabled = providers.filter(
    (item) => item.enabled && item.status !== "disabled" && item.availability !== "unavailable",
  );
  // ACO exposes one rules file per tool on the computer, not a rules file per account.
  const tools = new Map(enabled.map((item) => [item.driver, agentBrand(item)]));
  const [tab, setTab] = useState<string | null>(null);
  const selectedTool = selected
    ? enabled.find((item) => item.instanceId === selected)?.driver
    : enabled[0]?.driver;
  const current = tab ?? selectedTool;
  const currentName = enabled.find((item) => item.driver === current);

  const m = useMessages();
  const bridgeComputer = useBridgeComputer();
  const defaultMode = useScopedSettings((settings) => settings.defaultRuntimeMode);
  const updateSettings = useUpdateScopedSettings();
  const ceiling = bridgeComputer?.maxRuntimeMode ?? null;
  const id = environment?.environmentId ?? null;
  const policy = useManagedPolicy(id);
  const canWrite =
    useEnvironmentScope(id, AuthSettingsWriteScope) &&
    !isManagedSettingPath(policy, "defaultRuntimeMode");
  const effectiveCeiling =
    policy?.limits?.maxRuntimeMode && modeAllowedUnder(policy.limits.maxRuntimeMode, ceiling)
      ? policy.limits.maxRuntimeMode
      : ceiling;
  const effective =
    effectiveCeiling && !modeAllowedUnder(defaultMode, effectiveCeiling)
      ? effectiveCeiling
      : defaultMode;
  const available = runtimeModeOptions.filter(
    (mode) =>
      canWrite && modeAllowedUnder(mode, ceiling) && !managedRuntimeModeDenial(policy, mode, m),
  );
  const tabStop = available.includes(effective) ? effective : available[0];
  return (
    <SettingsBlock
      id="default-permissions"
      title={gt`Permissions and approvals`}
      className="@container"
      action={
        <span className="text-xs text-muted-foreground">
          {canWrite ? (
            <T>Applies to new sessions.</T>
          ) : (
            <T>These permissions are managed for this computer.</T>
          )}
        </span>
      }
    >
      {(effectiveCeiling || policy) && (
        <SettingsNote>
          {gt`New session default · ${{ mode: m(runtimeModeConfig[effective].label) }}`}
          {effectiveCeiling &&
            ` · ${gt`Maximum · ${{ mode: m(runtimeModeConfig[effectiveCeiling].label) }}`}`}
          {policy && ` · ${gt`Managed by ${{ organization: policy.organization }}.`}`}
        </SettingsNote>
      )}
      <div
        role="radiogroup"
        onKeyDown={moveGroupFocus}
        aria-label={gt`Default permissions`}
        className="mt-1.5 grid grid-cols-1 gap-1 rounded-pac-card bg-foreground/[0.035] p-1 @min-[22rem]:grid-cols-2 @min-[42rem]:grid-cols-4 dark:bg-foreground/[0.06]"
      >
        {runtimeModeOptions.map((mode: RuntimeMode) => {
          const option = runtimeModeConfig[mode];
          const selected = effective === mode;
          const allowed = available.includes(mode);
          return (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={mode === tabStop ? 0 : -1}
              disabled={!allowed}
              onClick={() => {
                if (allowed && id && readEnvironmentScope(id, AuthSettingsWriteScope))
                  updateSettings({ defaultRuntimeMode: mode });
              }}
              className={cn(
                "flex min-w-0 flex-col gap-1.5 rounded-lg border p-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50",
                selected
                  ? "border-foreground/15 bg-card shadow-sm"
                  : "border-transparent hover:bg-foreground/[0.04]",
              )}
            >
              <span className="flex w-full items-center justify-between gap-2 text-sm font-medium text-foreground">
                {m(option.label)}
                <span
                  className={cn(
                    "flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                    selected ? "border-foreground bg-foreground" : "border-foreground/30",
                  )}
                >
                  {selected ? <span className="size-1.5 rounded-full bg-background" /> : null}
                </span>
              </span>
              <span className="text-xs leading-4 text-muted-foreground">
                {m(option.description)}
              </span>
            </button>
          );
        })}
      </div>
      {effective === "full-access" && (
        <p className="flex items-start gap-2 pt-3 text-pac-sm leading-5 text-pac-warn-text">
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {gt`In new sessions, the Agent can change files and run commands without asking. Project settings and Agent limits may further restrict access. Existing sessions keep their permissions.`}
        </p>
      )}
      {tools.size > 0 ? (
        <div className="mt-5 flex flex-col">
          <SettingsTabs
            label={gt`Per action`}
            value={currentName?.driver ?? ""}
            tabs={Array.from(tools, ([driver, name]) => ({ id: driver, label: name }))}
            onChange={setTab}
          />
          <span className="pt-4 pb-1 text-xs font-medium text-muted-foreground">
            <T>Per action</T>
          </span>
          {!currentName ? (
            <SettingsNote>{gt`Choose an enabled Agent to see its permissions.`}</SettingsNote>
          ) : harnessRuleSupport(currentName.driver) === "claude" ? (
            <>
              <SettingsNote>{gt`These rules apply to Claude accounts using the default configuration directory on this computer. Accounts with a separate directory may use different rules.`}</SettingsNote>
              <ClaudeRules />
            </>
          ) : (
            <SettingsNote>
              {gt`${{ name: agentBrand(currentName) }} follows the session's permission mode. Its driver has no per-action rules or command list to set here.`}
            </SettingsNote>
          )}
        </div>
      ) : null}
      {bridgeComputer ? (
        <div className="mt-3">
          <UpstreamRows>
            <PermissionCeilingRow computer={bridgeComputer} title={gt`Ceiling for this computer`} />
          </UpstreamRows>
        </div>
      ) : null}
    </SettingsBlock>
  );
}
