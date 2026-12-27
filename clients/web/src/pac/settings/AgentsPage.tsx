import { Navigate, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import {
  AuthProvidersManageScope,
  type EnvironmentId,
  type ServerProvider,
  isManagedDriverAllowed,
  AuthSettingsWriteScope,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { useState } from "react";
import { ProjectDefaultsSettings } from "~/components/settings/ProjectDefaultsSettings";
import { ProviderSettingsPanel } from "~/components/settings/ProviderSettingsPanel";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { ThreadsSettingsPanel } from "~/components/settings/SettingsPanels";
import { AgentUsage } from "./AgentUsage";
import { AgentDefaultAction, AgentDefaultRows } from "./AgentDefaultAction";
import { useAgentOverview } from "./useAgentOverview";
import { AgentBadge } from "./AgentConnections";
import { agentBilling, agentCheckFailure, agentIdentity, sharedLogins } from "./agentBilling.logic";
import { pacSettingsSubpathForLegacyPath } from "./nav.logic";
import { useEnvironmentProviders } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope } from "~/state/session";

import { pacPagePath } from "../pages.logic";
import { usePacComputer } from "../usePacApi";
import { AgentAccessSummary, sharedSignInNames } from "./AgentAccess";
import { AddAgentAccount, AddAgentDialog, type AddAgentChoice, AgentChooser } from "./AgentChooser";
import { AgentModels } from "./AgentModels";
import {
  agentInstance,
  agentLabel,
  agentLink,
  agentLinkScope,
  modelTarget,
} from "./agentTargets.logic";
import { EnableAgent } from "./AgentActions";
import { harnessState } from "./data.logic";
import { HarnessSignIn } from "../harness/HarnessSignIn";
import { usePacApiFor } from "../usePacApi";
import { AgentComputer, PacProviderView } from "./controlsContext";
import HarnessPage, { HarnessPermissions } from "./HarnessPage";
import { HarnessUpdates } from "./HarnessUpdates";
import { harnessUpdateRows, hasHarnessUpdate } from "./harnessUpdates.logic";
import type { PacSettingsPageProps } from "./index";
import { useSharedSignInRefresh } from "./useSharedSignInRefresh";
import {
  CollapsibleSettingsBlock,
  PillButton,
  ScopeTag,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  SettingsPageBody,
  SettingsTabs,
} from "./ui";

const TABS = ["tools", "models", "defaults", "updates", "usage"] as const;
type Tab = (typeof TABS)[number];

export default function AgentsPage({ rest }: PacSettingsPageProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { computer } = usePacComputer();
  const { environment } = useSettingsScope();
  const id = environment?.environmentId ?? null;
  const byEnvironment = useEnvironmentProviders();
  const providers = (id && byEnvironment.get(id)) || [];
  useSharedSignInRefresh(id, providers);
  const updates = harnessUpdateRows(
    providers,
    environment?.serverConfig?.settings.providerInstances,
  );
  const count = updates.filter(hasHarnessUpdate).length;
  const canManage = useEnvironmentScope(id, AuthProvidersManageScope);
  const policy = useManagedPolicy(id);
  const [head = "", detail = ""] = rest.split("/");
  const tab = TABS.find((candidate) => candidate === head) ?? "tools";
  const adding = head === "add";
  const editing = head === "manage";
  const router = useRouter();
  const { search, hash, href } = useLocation();
  const canWrite = useEnvironmentScope(id, AuthSettingsWriteScope);
  const selected = agentInstance(rest, search.instanceId);
  const scope = agentLinkScope(
    search.environmentId,
    computer?.environmentId,
    environment?.connection.phase === "connected" ? id : null,
  );
  const wrongComputer = scope === "different";
  const go = (path: string, replace = false) =>
    void navigate({ ...agentLink(id, path, wrongComputer ? undefined : selected), replace });
  const account = providers.find((item) => item.instanceId === detail);
  if (scope === "pending") {
    return (
      <SettingsPageBody
        title={gt`Models & Agents`}
        tag={<ScopeTag scope="computer" computer={computer} />}
      >
        <SettingsNote>
          {computer?.status === "offline" ? (
            <T>Select a connected computer to manage Agents.</T>
          ) : (
            gt`Connecting…`
          )}
        </SettingsNote>
      </SettingsPageBody>
    );
  }
  if (wrongComputer) {
    return (
      <SettingsPageBody
        title={gt`Models & Agents`}
        tag={<ScopeTag scope="computer" computer={computer} />}
      >
        <SettingsLine
          title={gt`This link belongs to another computer.`}
          description={gt`Choose an account on this computer or switch back to continue. Nothing has been saved here.`}
          control={<PillButton onClick={() => go("tools", true)}>{gt`Choose an Agent`}</PillButton>}
        />
      </SettingsPageBody>
    );
  }
  if (head === "advanced") {
    const moved = pacSettingsSubpathForLegacyPath("/settings/providers", hash);
    const destination =
      moved?.startsWith("agents/") && moved !== "agents/tools" ? moved : "agents/usage";
    return (
      <Navigate
        to={pacPagePath("settings", destination)}
        search={search}
        hash={hash || "usage-providers"}
        replace
      />
    );
  }
  const overview = tab === "tools" && !adding && !editing;
  const showAdd = canManage && policy?.limits?.providers?.allowedDrivers?.length !== 0;
  return (
    <SettingsPageBody
      title={gt({
        context: "PAC settings section: Agent CLIs, model providers, defaults and usage",
      })`Models & Agents`}
      tag={<ScopeTag scope="computer" computer={computer} />}
    >
      <SettingsTabs<Tab>
        label={gt`Models & Agents sections`}
        value={tab}
        tabs={[
          { id: "tools", label: gt({ context: "PAC Agent settings tab" })`Agents` },
          { id: "models", label: gt`Manage models` },
          { id: "defaults", label: gt`Defaults & permissions` },
          {
            id: "updates",
            label: count ? gt`Agent tool updates (${{ count }})` : gt`Agent tool updates`,
          },
          { id: "usage", label: gt`Usage` },
        ]}
        onChange={(next) => go(next, !editing && !adding)}
      />
      {environment && id && (
        <AgentComputer
          value={{
            id,
            label: computer?.label ?? environment.label,
            onRemoved: (removed) => {
              if (editing && removed === detail && router.state.location.href === href)
                void navigate({ ...agentLink(id, "tools"), replace: true });
            },
          }}
        >
          {!canWrite && !canManage && (
            <SettingsNote>{gt`View only. You can check connections and usage on this computer.`}</SettingsNote>
          )}
          {overview && (
            <HarnessPage
              key={JSON.stringify([id, detail])}
              rest={detail}
              providers={providers}
              updates={updates}
              onAdd={showAdd ? () => go("add") : undefined}
            />
          )}
          {adding && (
            <AgentChooser
              key={JSON.stringify([id, detail])}
              addingTo={detail}
              environmentId={id}
              computer={computer?.label ?? environment.label}
              providers={providers}
              selected={selected}
            />
          )}
          {editing && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <PillButton tone="ghost" onClick={() => go("tools")}>
                  <ArrowLeftIcon />
                  <T>Back to Agents</T>
                </PillButton>
                {modelTarget(providers, detail) && (
                  <PillButton onClick={() => go(`models/${detail}`)}>
                    <T>Manage models</T>
                  </PillButton>
                )}
              </div>
              {account && isManagedDriverAllowed(policy, account.driver) ? (
                <AgentAccount
                  key={JSON.stringify([id, detail])}
                  environmentId={id}
                  computer={computer?.label ?? environment.label}
                  provider={account}
                  providers={providers}
                  canManage={canManage}
                />
              ) : (
                <SettingsNote>{gt`This Agent is unavailable on this computer.`}</SettingsNote>
              )}
            </>
          )}
          {tab === "models" && (
            <AgentModels
              environmentId={id}
              computer={computer?.label ?? environment.label}
              providers={providers}
              detail={detail}
            />
          )}
          {tab === "defaults" && (
            <DefaultsTab environmentId={id} showAll={detail === "threads"} selected={selected} />
          )}
          {tab === "updates" && (
            <>
              <HarnessUpdates environmentId={id} rows={updates} />
              <PacProviderView value="updates">
                <ProviderSettingsPanel environmentId={id} scoped />
              </PacProviderView>
            </>
          )}
          {tab === "usage" && (
            <AgentUsage
              key={JSON.stringify([id, detail])}
              environmentId={id}
              computer={computer?.label ?? environment.label}
              providers={providers}
              detail={detail}
            />
          )}
        </AgentComputer>
      )}
    </SettingsPageBody>
  );
}

function AgentAccount({
  environmentId,
  computer,
  provider,
  providers,
  canManage,
}: {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly provider: ServerProvider;
  readonly providers: readonly ServerProvider[];
  readonly canManage: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const m = useMessages();
  const { defaults } = useAgentOverview(environmentId, providers);
  const billing = agentBilling(provider, m);
  const identity = agentIdentity(provider);
  const shared = sharedLogins(provider, providers);
  const paths = provider.runtimePaths;
  const config = defaults.settings.providerInstances[provider.instanceId]?.config;
  const configuredDirectory =
    config !== null &&
    typeof config === "object" &&
    (("shadowHomePath" in config &&
      typeof config.shadowHomePath === "string" &&
      config.shadowHomePath.trim()) ||
      ("homePath" in config && typeof config.homePath === "string" && config.homePath.trim()));
  const directory = canManage
    ? paths?.shadowHomePath || paths?.homePath || configuredDirectory || undefined
    : undefined;
  const api = usePacApiFor(environmentId);
  const state = harnessState(provider);
  const name = agentLabel(provider, providers);
  const { target } = useSettingsScope();
  const account = { provider, providers, instances: target?.settings.providerInstances };
  const names =
    canManage && account.instances && !provider.auth.credentialScope
      ? sharedSignInNames(account, gt)
      : null;
  const [adding, setAdding] = useState<AddAgentChoice | null>(null);
  return (
    <>
      <SettingsBlock
        title={
          <span className="flex flex-wrap items-center gap-2 wrap-anywhere">
            {name}
            <AgentBadge provider={provider} defaults={defaults} />
          </span>
        }
        id={`agent-${provider.instanceId}`}
        action={
          <>
            {provider.version && (
              <span className="text-xs text-muted-foreground">
                {gt`Version`} {provider.version}
              </span>
            )}
            <AddAgentAccount
              environmentId={environmentId}
              provider={provider}
              providers={providers}
              onAdd={setAdding}
            />
          </>
        }
      >
        {!canManage && (
          <SettingsNote>{gt`Only an administrator can change these Agent settings.`}</SettingsNote>
        )}
        {state === "disabled" ? (
          <SettingsLine
            title={gt`Not enabled on this computer`}
            description={gt`Enable the Agent to check installation and sign-in.`}
            control={<EnableAgent environmentId={environmentId} provider={provider} name={name} />}
          />
        ) : (
          <>
            <dl className="my-2 rounded-pac-card bg-foreground/[0.035] px-4 py-2 text-sm">
              {[
                [gt`Computer`, computer],
                [gt`Account`, identity],
                [gt`Connection`, [billing.label, billing.detail].filter(Boolean).join(" · ")],
                [gt`Sign-in directory`, directory],
                [
                  gt`Shared sign-in`,
                  shared.length > 1
                    ? shared.map((item) => agentLabel(item, providers)).join(" · ")
                    : "",
                ],
              ].map(
                ([key, value]) =>
                  value && (
                    <div
                      key={key}
                      className="flex flex-wrap justify-between gap-x-4 gap-y-1 py-1.5"
                    >
                      <dt className="text-muted-foreground">{key}</dt>
                      <dd className="min-w-0 wrap-anywhere" dir="auto">
                        {value}
                      </dd>
                    </div>
                  ),
              )}
            </dl>
            {billing.kind === "gateway" && (
              <SettingsNote>{gt`Requests go to this gateway. Check its billing terms before changing the default.`}</SettingsNote>
            )}
            {billing.kind === "unknown-route" && (
              <SettingsNote>{gt`PAC could not verify the request destination. Check the configuration and refresh before using this connection as the default.`}</SettingsNote>
            )}
            {shared.length > 1 && (
              <SettingsNote>{gt`Changing this sign-in affects the configurations listed above. Renaming a connection does not separate its credentials.`}</SettingsNote>
            )}
            {names && (
              <SettingsNote>{gt`Shares one sign-in with ${{ names }}. Changing the account or signing out applies to all of them.`}</SettingsNote>
            )}
            {state === "ready" && (
              <div className="flex flex-wrap items-center gap-2 py-2">
                <AgentDefaultAction provider={provider} />
                <PillButton
                  onClick={() =>
                    void navigate(agentLink(environmentId, `usage/${provider.instanceId}`))
                  }
                >{gt`Usage and billing`}</PillButton>
              </div>
            )}
            {state === "checking" && <SettingsLine title={gt`Checking…`} />}
            {state === "error" && provider.installed && (
              <SettingsNote>{agentCheckFailure(provider, m)}</SettingsNote>
            )}
            {canManage && state !== "checking" && (
              <CollapsibleSettingsBlock
                title={gt`Sign-in and credentials`}
                description={gt`Manage this connection’s sign-in or API key.`}
                defaultOpen={state !== "ready" && !(state === "error" && provider.installed)}
              >
                {state === "ready" &&
                  billing.kind !== "unknown-route" &&
                  billing.kind !== "gateway" &&
                  billing.kind !== "per-model" && (
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <AgentAccessSummary {...account} />
                    </div>
                  )}
                <HarnessSignIn
                  api={api}
                  environmentId={environmentId}
                  computerLabel={computer}
                  provider={provider}
                  focused
                />
              </CollapsibleSettingsBlock>
            )}
          </>
        )}
      </SettingsBlock>
      {adding && (
        <AddAgentDialog
          environmentId={environmentId}
          computer={computer}
          providers={providers}
          choice={adding}
          onClose={() => setAdding(null)}
        />
      )}
      <CollapsibleSettingsBlock
        id="agent-configuration"
        title={gt`Advanced configuration`}
        description={gt`Name, usage access, executable path and environment variables.`}
      >
        <PacProviderView value="manage">
          <ProviderSettingsPanel
            environmentId={environmentId}
            instanceId={provider.instanceId}
            scoped
          />
        </PacProviderView>
      </CollapsibleSettingsBlock>
    </>
  );
}

function DefaultsTab(props: {
  readonly environmentId: EnvironmentId;
  readonly showAll: boolean;
  readonly selected: string | undefined;
}) {
  const gt = useGT();
  return (
    <>
      <ProjectDefaultsSettings category="project" pacAgentDefaults={<AgentDefaultRows />} />
      <HarnessPermissions selected={props.selected} />
      <CollapsibleSettingsBlock
        id="thread-options"
        title={gt`Session preferences`}
        description={gt`Usage-limit recovery, inactive sessions, response streaming and title generation.`}
        forceOpen={props.showAll}
      >
        <ThreadsSettingsPanel includeDefaults={false} />
        <PacProviderView value="defaults">
          <ProviderSettingsPanel environmentId={props.environmentId} scoped />
        </PacProviderView>
      </CollapsibleSettingsBlock>
    </>
  );
}
