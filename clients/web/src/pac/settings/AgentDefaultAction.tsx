import { use, useState } from "react";
import { AgentComputer } from "./controlsContext";
import { useNavigate } from "@tanstack/react-router";
import {
  AuthSettingsWriteScope,
  isManagedSettingPath,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useGT, useMessages } from "gt-react";
import { agentBilling } from "./agentBilling.logic";
import { CircleAlertIcon } from "lucide-react";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "~/components/chat/ProviderModelPicker";
import { TraitsPicker } from "~/components/chat/TraitsPicker";
import {
  useOptionalSettingsScope,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "~/components/settings/settingsLayout";
import { useUpdateScopedSettings } from "~/components/settings/useScopedSettings";
import { useEnvironmentProvidersIgnoringCheckedAt } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope } from "~/state/session";
import { agentLink } from "./agentTargets.logic";
import type { AgentDefaultChange, AgentDefaultKey, AgentDefaults } from "./agentDefault.logic";
import { useAgentOverview } from "./useAgentOverview";
import {
  AgentChargeNote,
  AgentDefaultConfirm,
  billable,
  defaultDescription,
} from "./AgentDefaultConfirm";
import { PillButton, SettingsLine, SettingsNote } from "./ui";

function useDefaults() {
  const { target, targets } = useSettingsScope();
  const computer = use(AgentComputer);
  const id = target?.environmentId ?? null;
  const byEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const providers = id ? byEnvironment.get(id) : undefined;
  const { defaults } = useAgentOverview(id, providers ?? []);
  const write = useEnvironmentScope(id, AuthSettingsWriteScope);
  if (!target || target.projectId !== null || targets.length !== 1 || !providers) return null;
  return {
    ...defaults,
    environmentId: target.environmentId,
    label: computer?.id === target.environmentId ? computer.label : target.label,
    write,
  };
}

type ComputerDefaults = AgentDefaults & {
  environmentId: EnvironmentId;
  label: string;
  write: boolean;
};

function ReviewChange({
  data,
  change,
  close,
}: {
  data: ComputerDefaults;
  change: AgentDefaultChange;
  close: () => void;
}) {
  const [plan] = useState(() => data.plan(change));
  return (
    <AgentDefaultConfirm
      environmentId={data.environmentId}
      computer={data.label}
      change={change}
      plan={plan}
      onClose={close}
    />
  );
}

function Choice({
  data,
  slot,
  provider,
}: {
  data: ComputerDefaults;
  slot: AgentDefaultKey;
  provider?: ServerProvider;
}) {
  const navigate = useNavigate();
  const gt = useGT();
  const [change, setChange] = useState<AgentDefaultChange | null>(null);
  const update = useUpdateScopedSettings();
  const backup = slot === "fallbackModelSelection";
  const current = data.current(slot);
  const entry = data.entryFor(current);
  const entries = provider
    ? data.entries.filter((item) => item.instanceId === provider.instanceId)
    : data.entries;
  const selected = provider && current?.instanceId !== provider.instanceId ? null : current;
  const start =
    provider?.instanceId ??
    (entry?.enabled && entry.isAvailable ? entry.instanceId : undefined) ??
    entries.find((item) => item.enabled && item.isAvailable)?.instanceId ??
    entries[0]?.instanceId;
  const label = provider
    ? selected
      ? gt`Change default model`
      : gt`Set as default for new chats`
    : current
      ? gt`Change`
      : gt`Choose`;
  const request = (value: ModelSelection | null) => setChange({ key: slot, value });
  const saved = data.settings[slot];
  const canEdit = data.write && !data.locked(slot);
  if (!canEdit && !change)
    return provider ? null : (
      <span className="text-pac-sm text-muted-foreground">
        {data.locked(slot) ? data.issueFor(slot, current) : gt`Read only`}
      </span>
    );
  return (
    <>
      {!provider && saved && (
        <PillButton
          tone="ghost"
          aria-label={backup ? gt`Remove fallback model` : gt`Restore automatic selection`}
          onClick={() => request(null)}
        >
          {backup ? gt`Remove` : gt`Restore automatic selection`}
        </PillButton>
      )}
      {start && (
        <ProviderModelPicker
          environmentId={data.environmentId}
          activeInstanceId={start}
          model={selected?.instanceId === start ? selected.model : ""}
          lockedProvider={null}
          instanceEntries={entries}
          modelOptionsByInstance={data.options}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          triggerLabel={label}
          triggerAriaLabel={provider ? label : backup ? gt`Fallback model` : gt`Default model`}
          {...(backup
            ? {
                fallbackOption: {
                  isSelected: !current,
                  defaultModel: data.primary,
                  onClear: () => {
                    if (saved) request(null);
                  },
                },
              }
            : {})}
          getModelDisabledReason={(instanceId, model) => data.issueFor(slot, { instanceId, model })}
          onOpenProviderSetup={(id) => void navigate(agentLink(data.environmentId, `manage/${id}`))}
          onInstanceModelChange={(id, model) => {
            const value = pickModelSelection(current, id, model);
            if (value !== saved) request(value);
          }}
        />
      )}
      {!provider && current && entry && !data.issueFor(slot, current) && (
        <TraitsPicker
          provider={entry.driverKind}
          models={entry.models}
          model={current.model}
          modelOptions={current.options ?? []}
          closeOnClick={false}
          allowPromptInjectedEffort={false}
          triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
          onModelOptionsChange={(options) => {
            const value = createModelSelection(current.instanceId, current.model, options);
            // Editing the automatic choice pins a connection, unlike changing effort on an explicit model.
            if (!saved) request(value);
            else update({ [slot]: value });
          }}
        />
      )}
      {change && <ReviewChange data={data} change={change} close={() => setChange(null)} />}
    </>
  );
}

function ConnectionDefault({
  provider,
  model,
}: {
  provider: ServerProvider;
  model?: string | undefined;
}) {
  const gt = useGT();
  const data = useDefaults();
  const [choice, setChoice] = useState<ModelSelection | null>(null);
  if (!data) return null;
  if (!model) return <Choice data={data} slot="defaultModelSelection" provider={provider} />;
  const value = { instanceId: provider.instanceId, model };
  if (data.same(value, data.settings.defaultModelSelection))
    return <span className="text-pac-sm text-muted-foreground">{gt`Default model`}</span>;
  const reason = data.issueFor("defaultModelSelection", value);
  return (
    <>
      {reason ? (
        <span className="text-pac-sm text-muted-foreground">{reason}</span>
      ) : (
        <PillButton onClick={() => setChoice(value)}>{gt`Set as default for new chats`}</PillButton>
      )}
      {choice && (
        <ReviewChange
          data={data}
          change={{ key: "defaultModelSelection", value: choice }}
          close={() => setChoice(null)}
        />
      )}
    </>
  );
}

export function AgentDefaultAction(props: {
  provider: ServerProvider;
  model?: string | undefined;
}) {
  const scope = useOptionalSettingsScope();
  const id = scope?.target?.environmentId ?? null;
  const policy = useManagedPolicy(id);
  const write = useEnvironmentScope(id, AuthSettingsWriteScope);
  const resolve = useMessages();
  if (!id || !write || isManagedSettingPath(policy, "defaultModelSelection")) return null;
  if (agentBilling(props.provider, resolve, props.model).kind === "unknown-route") return null;
  return (
    <ConnectionDefault
      key={JSON.stringify([id, props.provider.instanceId, props.model])}
      {...props}
    />
  );
}

function DefaultRow({ data, slot }: { data: ComputerDefaults; slot: AgentDefaultKey }) {
  const gt = useGT();
  const navigate = useNavigate();
  const backup = slot === "fallbackModelSelection";
  const value = data.current(slot);
  const entry = data.entryFor(value);
  const info = data.details(value);
  const fallback = data.details(data.fallback);
  const notice =
    !backup && info?.limited
      ? !fallback
        ? gt`No fallback is set. New chats will not automatically switch to another connection.`
        : data.usingFallback && !fallback.problem
          ? gt`New chats may switch to ${{ model: defaultDescription(fallback) }} if the project permits it.`
          : gt`The saved fallback cannot be used. Check its connection or choose another model.`
      : "";
  const issue =
    backup && data.same(value, data.primary)
      ? gt`The fallback matches the default. Choose a different model or remove it.`
      : info?.problem;
  const view = entry ? `manage/${entry.instanceId}` : "tools";
  return (
    <div className="py-2">
      <SettingsLine
        id={backup ? "fallback-model" : "default-model"}
        className="border-b-0"
        title={
          backup
            ? gt`Fallback model`
            : data.settings.defaultModelSelection
              ? gt`Default model`
              : gt`Default model · Automatic`
        }
        description={defaultDescription(info) ?? (backup ? gt`Not set` : gt`No model available`)}
        leading={
          entry && (
            <ProviderInstanceIcon
              driverKind={entry.driverKind}
              displayName={entry.displayName}
              accentColor={entry.accentColor}
              acpRegistryIconUrl={entry.acpRegistryIconUrl}
              className="size-7"
            />
          )
        }
        control={<Choice data={data} slot={slot} />}
      />
      {issue ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl bg-foreground/4 px-3.5 py-2 text-pac-sm leading-5 text-muted-foreground">
          <span className="flex min-w-[min(100%,14rem)] flex-1 items-start gap-2.5 wrap-anywhere">
            <CircleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {issue} {notice}
            </span>
          </span>
          <PillButton
            tone="ghost"
            onClick={() => void navigate(agentLink(data.environmentId, view))}
          >
            {entry ? gt`View connection` : gt`Back to Agents`}
          </PillButton>
        </div>
      ) : info && billable(info) ? (
        <AgentChargeNote info={info} backup={backup} />
      ) : null}
    </div>
  );
}

export function AgentDefaultRows() {
  const data = useDefaults();
  const gt = useGT();
  if (!data)
    return <SettingsNote>{gt`Select a connected computer to manage Agents.`}</SettingsNote>;
  return (
    <div key={data.environmentId}>
      <SettingsNote>{gt`Applies to new chats on ${{ computer: data.label }}. Projects can override the default model.`}</SettingsNote>
      <DefaultRow slot="defaultModelSelection" data={data} />
      <DefaultRow slot="fallbackModelSelection" data={data} />
      <p className="pb-3 text-pac-sm leading-5 text-muted-foreground">
        {gt`New chats use the fallback only when you have not picked a model, the default has reached its limit and the project allows the fallback. A sign-in or usage check failure alone will not cause a switch.`}
      </p>
    </div>
  );
}
