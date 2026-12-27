import { RegistryContext } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon } from "lucide-react";
import { use, useState } from "react";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import {
  useSettingsSearchTarget,
  useSettingsSearchTargetId,
} from "~/components/settings/settingsLayout";
import { AgentRefreshButton } from "./AgentActions";
import { ProviderSettingsPanel } from "~/components/settings/ProviderSettingsPanel";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { readEnvironment } from "~/state/environments";
import { managedInstanceLocks, useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentScope, readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { HarnessSignIn } from "../harness/HarnessSignIn";
import { usePacApiFor } from "../usePacApi";
import { agentLabel, agentLink, modelTarget } from "./agentTargets.logic";
import { PacModelTarget, PacProviderView } from "./controlsContext";
import { harnessState } from "./data.logic";
import { PacSelect, PillButton, SettingsBlock, SettingsLine, SettingsNote, StatusText } from "./ui";
import { agentBilling, agentIdentity, modelService, usageWindowName } from "./agentBilling.logic";
import { useAgentOverview } from "./useAgentOverview";
import { exhaustedConnectionWindow } from "@t3tools/shared/usageLimits";
import { createModelSelection } from "@t3tools/shared/model";
import "./agentModels.css";

const modelAccountStates = {
  ready: { label: msg("Signed in"), tone: "ok" },
  "signed-out": { label: msg("Not signed in"), tone: "warn" },
  "not-installed": { label: msg("Not installed"), tone: "off" },
  checking: { label: msg("Checking…"), tone: "off" },
  error: { label: msg("Agent unavailable"), tone: "error" },
  unknown: { label: msg("Sign-in status unknown"), tone: "off" },
  disabled: { label: msg("Not enabled"), tone: "off" },
} as const;

interface AgentModelsProps {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly providers: readonly ServerProvider[];
  readonly detail: string;
}

export function AgentModels(props: AgentModelsProps) {
  const navigate = useNavigate();
  const { environmentId, providers, detail } = props;
  const policy = useManagedPolicy(environmentId);
  const options = providers.filter(
    (item) =>
      item.enabled &&
      item.status !== "disabled" &&
      item.availability !== "unavailable" &&
      providerClients.get(item.driver) &&
      isManagedDriverAllowed(policy, item.driver),
  );
  const provider = modelTarget(options, detail);
  const addRequested = useSettingsSearchTargetId() === "add-model";
  const select = (instanceId: string, add = false) =>
    void navigate({
      ...agentLink(environmentId, `models/${instanceId}`),
      ...(add ? { hash: "add-model", hashScrollIntoView: false } : {}),
    });
  if (provider) {
    return (
      <ModelAccount
        key={provider.instanceId}
        {...props}
        addRequested={addRequested}
        provider={provider}
        options={options}
        onSelect={select}
      />
    );
  }
  return (
    <AccountChoices {...props} options={options} onSelect={select} addRequested={addRequested} />
  );
}

function AccountChoices({
  environmentId,
  providers,
  detail,
  options,
  onSelect,
  addRequested,
}: AgentModelsProps & {
  readonly options: readonly ServerProvider[];
  readonly onSelect: (instanceId: string, add: boolean) => void;
  readonly addRequested: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const focusChoice = useSettingsSearchTarget<HTMLButtonElement>("add-model");
  // Consume the search target here so the same search can be repeated. Keep
  // the intent only until this chooser closes, without selecting an account.
  const requestAdd = (option: HTMLButtonElement | null) => {
    if (!option) return;
    setAdding(true);
    focusChoice(option);
  };
  return (
    <SettingsBlock
      title={adding || addRequested ? gt`Add a model` : gt`Agent accounts`}
      {...(options.length ? {} : { id: "add-model" })}
    >
      {detail && (
        <p role="alert" className="pt-3 text-sm text-pac-warn-text">
          {gt`This account is no longer available. Choose another Agent to continue. Drafts stay with the original account.`}
        </p>
      )}
      {options.length === 0 ? (
        <SettingsLine
          title={gt`Enable an Agent before adding models.`}
          control={
            <PillButton onClick={() => void navigate(agentLink(environmentId, "tools"))}>
              <T>Back to Agents</T>
            </PillButton>
          }
        />
      ) : adding || addRequested ? (
        <SettingsNote>{gt`Choose where to save the model. Each account has its own model list.`}</SettingsNote>
      ) : null}
      {options.map((item, index) => {
        const name = agentLabel(item, providers);
        const status = modelAccountStates[harnessState(item)];
        const billing = agentBilling(item, m);
        const builtIn = item.models.filter((model) => !model.isCustom).length;
        const custom = item.models.length - builtIn;
        const counts = [
          builtIn ? gt`Built-in · ${{ count: builtIn }}` : null,
          custom ? gt`Custom · ${{ count: custom }}` : null,
        ]
          .filter(Boolean)
          .join("  ·  ");
        return (
          <button
            key={item.instanceId}
            ref={addRequested && index === 0 ? requestAdd : undefined}
            type="button"
            onClick={() => onSelect(item.instanceId, adding || addRequested)}
            className="relative flex min-h-14 w-full min-w-0 items-center gap-3 rounded-lg px-2 py-2.5 text-left outline-none after:absolute after:inset-x-2 after:bottom-0 after:h-px after:bg-foreground/8 last:after:hidden hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
          >
            <ProviderInstanceIcon
              driverKind={item.driver}
              displayName={name}
              className="size-7 shrink-0"
            />
            <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-3 gap-y-1 wrap-anywhere">
              <span className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <span className="min-w-0 text-sm font-medium leading-5">{name}</span>
                <span className="min-w-0 text-pac-sm text-muted-foreground">
                  {harnessState(item) === "ready" ? (
                    [billing.label, billing.endpoint ?? (agentIdentity(item) || billing.detail)]
                      .filter(Boolean)
                      .join(" · ")
                  ) : (
                    <StatusText tone={status.tone}>{m(status.label)}</StatusText>
                  )}
                </span>
              </span>
              {counts && (
                <span className="text-pac-sm tabular-nums text-muted-foreground">{counts}</span>
              )}
            </span>
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
          </button>
        );
      })}
    </SettingsBlock>
  );
}

function ModelAccount({
  environmentId,
  computer,
  providers,
  provider,
  options,
  onSelect,
  addRequested,
}: AgentModelsProps & {
  readonly provider: ServerProvider;
  readonly options: readonly ServerProvider[];
  readonly onSelect: (id: string) => void;
  readonly addRequested: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const registry = use(RegistryContext);
  const { defaults, now } = useAgentOverview(environmentId, providers);
  const billing = agentBilling(provider, m);
  const identity = agentIdentity(provider);
  const api = usePacApiFor(environmentId);
  const [setup, setSetup] = useState(false);
  const [checking, setChecking] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const policy = useManagedPolicy(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const editable =
    canManage && !managedInstanceLocks(policy, provider.driver)?.configKeys.has("customModels");
  const name = agentLabel(provider, providers);
  const state = harnessState(provider);
  const canSave = () => {
    const snapshot = registry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [];
    const live = modelTarget(snapshot, provider.instanceId);
    const currentPolicy = registry.get(
      serverEnvironment.configValueAtom(environmentId),
    )?.managedPolicy;
    return (
      live?.driver === provider.driver &&
      readEnvironment(environmentId)?.connection.phase === "connected" &&
      readEnvironmentScope(environmentId, AuthProvidersManageScope) &&
      isManagedDriverAllowed(currentPolicy, provider.driver) &&
      !managedInstanceLocks(currentPolicy, provider.driver)?.configKeys.has("customModels")
    );
  };
  const check = async () => {
    if (checking || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    setChecking(true);
    setMessage(null);
    const result = await refresh({
      environmentId,
      input: { instanceId: provider.instanceId, refreshModels: true, fresh: true },
    });
    setChecking(false);
    setMessage(
      result._tag === "Success"
        ? gt`Status refreshed. No test message was sent.`
        : gt`Could not refresh. Check your connection and try again.`,
    );
  };
  const needsSetup = state !== "ready" && state !== "checking";
  const showSetup = setup && needsSetup && canManage;
  const label =
    state === "signed-out"
      ? gt`Sign in to ${{ name }}`
      : state === "not-installed"
        ? gt`Install ${{ name }}`
        : gt`Check ${{ name }}`;
  const reported = provider.models.filter((model) => !model.isCustom).length;
  const status =
    state === "ready" && billing.kind === "unknown-route"
      ? { label: msg("Check request destination"), tone: "warn" as const }
      : state === "ready" &&
          (billing.kind === "api" || billing.kind === "gateway" || billing.kind === "per-model")
        ? { label: msg("Configured"), tone: "ok" as const }
        : modelAccountStates[state];
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <SettingsBlock
        {...(!editable || provider.driver === "antigravity" ? { id: "add-model" } : {})}
        className="@container gap-2 rounded-pac-card border border-foreground/10 bg-card p-3"
      >
        <div className="flex items-center gap-2">
          <div
            data-pac-model-account=""
            className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1"
          >
            <PacSelect
              label={gt`Agent accounts`}
              width={240}
              value={provider.instanceId}
              options={options.map((item) => {
                const account = agentLabel(item, providers);
                return {
                  value: item.instanceId,
                  label: (
                    <span className="flex min-w-0 max-w-[70vw] items-center gap-2">
                      <ProviderInstanceIcon
                        driverKind={item.driver}
                        displayName={account}
                        className="size-5 shrink-0"
                      />
                      <span className="min-w-0 whitespace-normal wrap-anywhere">{account}</span>
                    </span>
                  ),
                };
              })}
              onChange={onSelect}
            />
            <StatusText tone={status.tone}>{m(status.label)}</StatusText>
          </div>
          {canRead && !showSetup && (
            <AgentRefreshButton
              label={gt`Refresh models`}
              refreshing={checking}
              disabled={state === "checking"}
              onRefresh={() => void check()}
            />
          )}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
          <div className="flex min-w-[min(100%,14rem)] flex-1 flex-wrap gap-x-4 gap-y-0.5 wrap-anywhere text-pac-sm leading-5 text-muted-foreground pointer-coarse:text-sm">
            <p>
              {state === "checking"
                ? gt`Checking installation and sign-in status.`
                : state === "signed-out"
                  ? gt`You can save a model ID now. Sign in to use it in chat.`
                  : state === "not-installed"
                    ? gt`Install the tool on this computer before using its models.`
                    : state === "error"
                      ? gt`Check the Agent and your access before trying again.`
                      : provider.modelsRetained
                        ? gt`The last check failed. Showing the previous model list.`
                        : gt`Models reported by the Agent · ${{ count: reported }}`}
            </p>
            <p>{[billing.label, billing.detail, identity].filter(Boolean).join(" · ")}</p>
            <p>{gt`Devices connected to ${{ computer }} share this list.`}</p>
          </div>
          {needsSetup && canManage && (
            <PillButton
              className="max-w-full wrap-anywhere"
              aria-expanded={setup}
              onClick={() => setSetup(!setup)}
            >
              {setup ? gt`Close` : label}
            </PillButton>
          )}
        </div>
        {message && !showSetup && (
          <p role="status" className="pb-2 text-sm text-muted-foreground">
            {message}
          </p>
        )}
        {showSetup && (
          <HarnessSignIn
            api={api}
            environmentId={environmentId}
            computerLabel={computer}
            provider={provider}
            focused
          />
        )}
      </SettingsBlock>
      {(!editable || provider.driver === "antigravity") && (
        <SettingsNote>
          {provider.driver === "antigravity"
            ? gt`This Agent manages its own model list.`
            : gt`You can view models. Adding a model requires permission to manage Agents.`}
        </SettingsNote>
      )}
      <PacModelTarget
        value={{
          environmentId,
          provider,
          name,
          canSave,
          addRequested,
          describeModel: (slug) => {
            const selection = createModelSelection(provider.instanceId, slug);
            const limit = exhaustedConnectionWindow(provider, now, slug);
            return [
              defaults.same(defaults.primary, selection)
                ? defaults.settings.defaultModelSelection
                  ? gt`Default`
                  : gt`Automatic`
                : null,
              defaults.same(defaults.fallback, selection) ? gt`Fallback` : null,
              modelService(provider, slug),
              limit ? gt`${{ limit: usageWindowName(limit, m) }} limit reached.` : null,
            ]
              .filter(Boolean)
              .join(" · ");
          },
        }}
      >
        <PacProviderView value="models">
          <div data-pac-agent-models="">
            <ProviderSettingsPanel
              environmentId={environmentId}
              instanceId={provider.instanceId}
              scoped
            />
          </div>
        </PacProviderView>
      </PacModelTarget>
    </div>
  );
}
