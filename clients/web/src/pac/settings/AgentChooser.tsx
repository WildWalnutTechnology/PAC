import { useNavigate } from "@tanstack/react-router";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  isManagedDriverAllowed,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import { useRef, useState } from "react";

import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { AddProviderInstanceDialog } from "~/components/settings/AddProviderInstanceDialog";
import { AddManagedCodexAccountDialog } from "~/components/settings/CodexSetupSection";
import { providerClients } from "~/components/settings/providerDriverMeta";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { managedInstanceLocks, useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope } from "~/state/session";

import { HarnessSignIn } from "../harness/HarnessSignIn";
import { usePacApiFor } from "../usePacApi";
import { harnessState } from "./data.logic";
import { isPacliProvider } from "../pacli.logic";
import { agentBilling, agentIdentity } from "./agentBilling.logic";
import { agentLabel, agentLink } from "./agentTargets.logic";
import { EnableAgent } from "./AgentActions";
import { PillButton, SettingsBlock, SettingsLine, SettingsNote } from "./ui";

function nextAccountName(label: string, instances: readonly ServerProvider[]) {
  const names = new Set(instances.map((item) => item.displayName ?? label));
  if (!names.has(label)) return label;
  let suffix = 2;
  while (names.has(`${label} ${suffix}`)) suffix++;
  return `${label} ${suffix}`;
}

interface AgentChooserProps {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly providers: readonly ServerProvider[];
  readonly selected?: ProviderInstanceId | undefined;
  readonly addingTo?: string | undefined;
}

export interface AddAgentChoice {
  readonly driver: ProviderDriverKind;
  readonly managed?: boolean;
  readonly label?: string;
}

export function AddAgentDialog({
  environmentId,
  computer,
  providers,
  choice,
  onClose,
}: AgentChooserProps & {
  readonly choice: AddAgentChoice;
  readonly onClose: () => void;
}) {
  const navigate = useNavigate();
  const created = useRef<ProviderInstanceId | null>(null);
  const policy = useManagedPolicy(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const close = () => {
    onClose();
    if (created.current) void navigate(agentLink(environmentId, `manage/${created.current}`));
    created.current = null;
  };
  const onCreated = (id: ProviderInstanceId) => {
    created.current = id;
  };
  if (!canManage || !isManagedDriverAllowed(policy, choice.driver)) return null;
  if (choice.managed) {
    if (managedInstanceLocks(policy, choice.driver)?.configKeys.has("setupMode")) return null;
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onClose={close}
        onAccountCreated={onCreated}
      />
    );
  }
  return (
    <AddProviderInstanceDialog
      open
      pacDriver={choice.driver}
      pacLabel={choice.label}
      pacReservedIds={providers.filter((item) => item.enabled).map((item) => item.instanceId)}
      showMoreProviders={choice.driver === "acpRegistry"}
      environmentId={environmentId}
      environmentLabel={computer}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      onCreated={onCreated}
    />
  );
}

/** Adds another account of an Agent that is already on this computer. */
export function AddAgentAccount({
  environmentId,
  provider,
  providers,
  compact,
  onAdd,
}: Pick<AgentChooserProps, "environmentId" | "providers"> & {
  readonly provider: ServerProvider;
  readonly compact?: boolean;
  readonly onAdd: (choice: AddAgentChoice) => void;
}) {
  const gt = useGT();
  const { driver } = provider;
  const option = providerClients.get(driver);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const allowed = isManagedDriverAllowed(useManagedPolicy(environmentId), driver);
  if (
    !option ||
    !provider.enabled ||
    !canManage ||
    !allowed ||
    driver === "acpRegistry" ||
    driver === "grok" ||
    driver === "replay" ||
    isPacliProvider(provider)
  )
    return null;
  const existing = providers.filter((item) => item.driver === driver);
  const label = gt`Add a ${{ tool: option.label }} account`;
  const add = () => onAdd({ driver, label: nextAccountName(option.label, existing) });
  return compact ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <PillButton
            tone="ghost"
            className="min-w-9 px-0 pointer-coarse:min-w-11"
            aria-label={label}
            onClick={add}
          />
        }
      >
        <PlusIcon />
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  ) : (
    <PillButton tone="ghost" aria-label={label} onClick={add}>
      <PlusIcon />
      <T>Add account</T>
    </PillButton>
  );
}

function AgentAccountOptions(props: AgentChooserProps & { readonly provider: ServerProvider }) {
  const gt = useGT();
  const { environmentId, provider, providers } = props;
  const { driver } = provider;
  const option = providerClients.get(driver);
  const [choice, setChoice] = useState<AddAgentChoice | null>(null);
  const locks = managedInstanceLocks(useManagedPolicy(environmentId), driver);
  if (
    !option ||
    driver === "acpRegistry" ||
    driver === "grok" ||
    driver === "replay" ||
    isPacliProvider(provider) ||
    !provider.enabled
  )
    return null;
  const chatGpt = driver === "codex" && !locks?.configKeys.has("setupMode");
  const existing = providers.filter((item) => item.driver === driver);
  return (
    <SettingsBlock
      title={
        props.addingTo
          ? gt`Add a connection to ${{ name: option.label }}`
          : gt`Accounts and configurations`
      }
    >
      {chatGpt && (
        <SettingsLine
          title={gt`Connect another ChatGPT account`}
          description={gt`PAC keeps this sign-in separate from the computer’s default Codex account.`}
          control={
            <PillButton onClick={() => setChoice({ driver, managed: true })}>
              <T>Connect ChatGPT</T>
            </PillButton>
          }
        />
      )}
      <SettingsLine
        title={
          driver === "codex"
            ? gt`Use an API key or the Codex CLI`
            : gt`Add a ${{ tool: option.label }} configuration`
        }
        description={
          driver === "codex" || driver === "claudeAgent"
            ? gt`Choose where to store the sign-in. Keep a separate directory to use another account.`
            : gt`A new name does not separate sign-ins. Configurations using the same directory may use the same account.`
        }
        control={
          <PillButton
            onClick={() => setChoice({ driver, label: nextAccountName(option.label, existing) })}
          >{gt`Add configuration`}</PillButton>
        }
      />
      {choice && <AddAgentDialog {...props} choice={choice} onClose={() => setChoice(null)} />}
    </SettingsBlock>
  );
}

export function AgentChooser(props: AgentChooserProps) {
  const { environmentId, computer, providers } = props;
  const gt = useGT();
  const navigate = useNavigate();
  const m = useMessages();
  const policy = useManagedPolicy(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [choice, setChoice] = useState<AddAgentChoice | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const api = usePacApiFor(environmentId);
  const options = providerClients.definitions.filter(
    (option) =>
      isManagedDriverAllowed(policy, option.driverKind) &&
      option.driverKind !== "grok" &&
      option.driverKind !== "replay",
  );
  const go = (path: string) => void navigate(agentLink(environmentId, path, props.selected));
  const available = canManage && options.length > 0;
  const target = providers.find(
    (p) =>
      p.instanceId === props.addingTo &&
      p.enabled &&
      !isPacliProvider(p) &&
      p.driver !== "acpRegistry" &&
      options.some((option) => option.driverKind === p.driver),
  );
  const connect = (provider: ServerProvider) => (
    <PillButton
      aria-label={gt`Add a connection to ${{ name: agentLabel(provider, providers) }}`}
      onClick={() => go(`add/${provider.instanceId}`)}
    >
      <T>Add connection</T>
    </PillButton>
  );
  const row = (provider: ServerProvider, grouped: boolean) => {
    const state = harnessState(provider);
    const name = agentLabel(provider, providers);
    const signIn = state === "signed-out";
    const install = state === "not-installed";
    const open = expanded === provider.instanceId;
    const description =
      state === "disabled"
        ? undefined
        : state === "checking"
          ? gt`Checking…`
          : signIn
            ? gt`Installed · Not signed in`
            : install
              ? gt`Not installed`
              : state === "ready"
                ? [agentBilling(provider, m).label, agentIdentity(provider)]
                    .filter(Boolean)
                    .join(" · ")
                : gt`Check setup`;
    return (
      <div key={provider.instanceId} className={grouped ? "pl-4" : undefined}>
        <SettingsLine
          title={name}
          description={description}
          leading={
            !grouped && (
              <ProviderInstanceIcon
                driverKind={provider.driver}
                displayName={name}
                className="size-7"
              />
            )
          }
          control={
            <div className="flex flex-wrap items-center justify-end gap-1">
              {state === "checking" ? null : state === "disabled" ? (
                <EnableAgent
                  environmentId={environmentId}
                  provider={provider}
                  name={name}
                  onEnabled={() => go(`manage/${provider.instanceId}`)}
                />
              ) : signIn || install ? (
                <PillButton
                  aria-expanded={open}
                  aria-label={
                    open
                      ? gt`Close ${{ name }} setup`
                      : signIn
                        ? gt`Sign in to ${{ name }}`
                        : gt`Install ${{ name }}`
                  }
                  onClick={() => {
                    setExpanded(open ? null : provider.instanceId);
                    if (!open)
                      void navigate({
                        ...agentLink(environmentId, "add", provider.instanceId),
                        replace: true,
                      });
                  }}
                >
                  {open ? gt`Close` : signIn ? gt`Sign in` : gt`Install`}
                </PillButton>
              ) : (
                <>
                  <PillButton
                    tone="ghost"
                    aria-label={gt`Configure ${{ name }}`}
                    onClick={() => go(`manage/${provider.instanceId}`)}
                  >
                    {state === "ready" ? gt`Account` : gt`Check setup`}
                  </PillButton>
                </>
              )}
              {!grouped && (
                <AddAgentAccount
                  environmentId={environmentId}
                  providers={providers}
                  provider={provider}
                  compact
                  onAdd={setChoice}
                />
              )}
            </div>
          }
        />
        {open && (install || signIn) && (
          <div data-pac-settings-row="" className="border-b border-foreground/6 py-3">
            <HarnessSignIn
              api={api}
              environmentId={environmentId}
              computerLabel={computer}
              provider={provider}
              focused
            />
            <PillButton
              tone="ghost"
              onClick={() => go(`manage/${provider.instanceId}`)}
            >{gt`Account and configuration`}</PillButton>
          </div>
        )}
      </div>
    );
  };
  return (
    <SettingsBlock
      id="add-agent"
      title={gt`Add an Agent`}
      action={
        <PillButton tone="ghost" onClick={() => go("tools")}>
          <ArrowLeftIcon />
          <T>Back to Agents</T>
        </PillButton>
      }
    >
      {available && props.addingTo ? (
        target ? (
          <AgentAccountOptions {...props} provider={target} />
        ) : (
          <SettingsNote>{gt`This Agent is unavailable on this computer.`}</SettingsNote>
        )
      ) : available ? (
        <>
          <SettingsLine
            title={gt`Use a custom model`}
            description={gt`Add a model ID to an existing Agent.`}
            control={
              <PillButton onClick={() => go("models")}>
                <T>Open Models</T>
              </PillButton>
            }
          />
          {providers.some((item) => harnessState(item) === "disabled") && (
            <SettingsNote>{gt`Enable an Agent to check installation and sign-in on this computer.`}</SettingsNote>
          )}
          {options
            .filter((option) => option.driverKind !== "acpRegistry")
            .map((option) => {
              const existing = providers.filter(
                (item) => item.driver === option.driverKind && !isPacliProvider(item),
              );
              const firstActive = existing.find((item) => item.enabled);
              const only = existing.length === 1 && existing[0];
              if (only) return row(only, false);
              if (existing.length)
                return (
                  <div
                    key={option.driverKind}
                    className="flex min-w-0 items-start justify-between gap-3 py-1.5"
                  >
                    <details className="min-w-0 flex-1">
                      <summary className="cursor-pointer py-3 text-sm font-medium">
                        {gt`${{ name: option.label }} · ${{ count: existing.length }} configurations`}
                      </summary>
                      {existing.map((item) => row(item, true))}
                    </details>
                    {firstActive && <div className="pt-1">{connect(firstActive)}</div>}
                  </div>
                );
              return (
                <SettingsLine
                  key={option.driverKind}
                  leading={
                    <ProviderInstanceIcon
                      driverKind={option.driverKind}
                      displayName={option.label}
                      className="size-7"
                    />
                  }
                  title={option.label}
                  description={gt`Not configured`}
                  control={
                    <PillButton
                      aria-label={gt`Add ${{ name: option.label }}`}
                      onClick={() => setChoice({ driver: option.driverKind, label: option.label })}
                    >
                      <T>Add</T>
                    </PillButton>
                  }
                />
              );
            })}
          <div className="mt-3">
            {options
              .filter((option) => option.driverKind === "acpRegistry")
              .map((option) => (
                <SettingsLine
                  key={option.driverKind}
                  title={gt`Other Agents (ACP)`}
                  description={gt`Browse the registry or enter a local ACP command.`}
                  control={
                    <PillButton onClick={() => setChoice({ driver: option.driverKind })}>
                      <T>Browse ACP</T>
                    </PillButton>
                  }
                />
              ))}
          </div>
        </>
      ) : (
        <SettingsNote>
          <T>This computer does not allow you to add Agents.</T>
        </SettingsNote>
      )}
      {available && choice && (
        <AddAgentDialog {...props} choice={choice} onClose={() => setChoice(null)} />
      )}
    </SettingsBlock>
  );
}
