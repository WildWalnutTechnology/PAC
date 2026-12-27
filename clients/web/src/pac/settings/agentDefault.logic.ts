import {
  isManagedDriverAllowed,
  isManagedSettingPath,
  type ManagedPolicySummary,
  type ModelSelection,
  type ServerProvider,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { resolveSelectableModel } from "@t3tools/shared/model";
import {
  exhaustedConnectionWindow,
  newThreadModelIssue,
  resolveNewThreadModelSelection,
} from "@t3tools/shared/usageLimits";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import {
  getCustomModelOptionsByInstance,
  resolveEffectiveDefaultModelSelection,
} from "~/modelSelection";
import {
  providerInstanceEntriesFor,
  resolveProjectDefaultProviderModelSelection,
} from "~/providerInstances";
import {
  agentBilling,
  usesDirectorySignIn,
  agentIdentity,
  usageWindowName,
} from "./agentBilling.logic";
import { agentLabel } from "./agentTargets.logic";

export type AgentDefaultKey = "defaultModelSelection" | "fallbackModelSelection";
export type AgentDefaultChange = { key: AgentDefaultKey; value: ModelSelection | null };

const issueLabels = {
  missing: msg("This connection is no longer on this computer."),
  disabled: msg("This connection is turned off."),
  "not-installed": msg("Install the Agent first."),
  unavailable: msg("This connection is unavailable."),
  "signed-out": msg("Sign in to this connection again."),
  "unknown-auth": msg("Check the sign-in status first."),
  "unknown-route": msg("Check where requests are sent before using this connection."),
  "update-required": msg("Update the Agent to use this model."),
  "model-unavailable": msg("This model is unavailable."),
} as const;

export function agentDefaults(
  settings: UnifiedSettings,
  providers: readonly ServerProvider[],
  policy: ManagedPolicySummary | undefined,
  now: number,
  resolve: MessageResolver,
) {
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const options = getCustomModelOptionsByInstance(settings, providers);
  const byId = new Map(entries.map((entry) => [entry.instanceId, entry]));
  const candidate = resolveProjectDefaultProviderModelSelection(providers, settings, null);
  const automatic = candidate
    ? resolveEffectiveDefaultModelSelection(settings, providers, candidate)
    : null;
  const primary = settings.defaultModelSelection ?? automatic;
  const fallback = settings.fallbackModelSelection;
  const active = resolveNewThreadModelSelection({
    defaultSelection: primary,
    fallbackSelection: fallback,
    providers,
    settings,
    projectId: null,
    now,
  });
  const current = (key: AgentDefaultKey) => (key === "defaultModelSelection" ? primary : fallback);
  const locked = (key: AgentDefaultKey) => isManagedSettingPath(policy, key);
  const entryFor = (value: ModelSelection | null) =>
    value ? byId.get(value.instanceId) : undefined;
  const slug = (value: ModelSelection) => {
    const entry = entryFor(value);
    return (
      (entry && resolveSelectableModel(entry.driverKind, value.model, entry.models)) ?? value.model
    );
  };
  // Changing effort or using another alias does not give the same model a second quota.
  const same = (a: ModelSelection | null, b: ModelSelection | null) =>
    !!a && !!b && a.instanceId === b.instanceId && slug(a) === slug(b);

  const details = (value: ModelSelection | null) => {
    if (!value) return null;
    const provider = entryFor(value)?.snapshot;
    const id = slug(value);
    const model = provider?.models.find((item) => item.slug === id);
    const identity = provider ? agentIdentity(provider) : "";
    const label = provider ? agentLabel(provider, providers) : value.instanceId;
    const billing = provider ? agentBilling(provider, resolve, id) : null;
    const window = exhaustedConnectionWindow(provider, now, id);
    const issue = newThreadModelIssue(provider, id, settings);
    const blocked = issue
      ? resolve(issueLabels[issue])
      : !entryFor(value)?.enabled
        ? resolve(issueLabels.disabled)
        : provider && !isManagedDriverAllowed(policy, provider.driver)
          ? resolve(msg("Your organization has disabled this Agent."))
          : billing?.kind === "unknown-route"
            ? resolve(issueLabels["unknown-route"])
            : null;
    return {
      value,
      identity,
      billing,
      problem:
        blocked ??
        (window
          ? resolve(msg`${{ limit: usageWindowName(window, resolve) }} limit reached.`)
          : null),
      limited: !!window && !blocked,
      name: [label, model?.name || value.model].join(" · "),
      custom: !model || model.isCustom,
      driver: provider?.driver,
      auth: provider?.auth,
      usesLogin: provider && usesDirectorySignIn(provider),
    };
  };

  function issueFor(key: AgentDefaultKey, value: ModelSelection | null) {
    const backup = key === "fallbackModelSelection";
    if (locked(key)) return resolve(msg("This setting is managed by your organization."));
    if (backup && !value) return null;
    const target = value ?? automatic;
    if (!target) return resolve(msg("No model is available for automatic selection."));
    if (backup && same(target, primary))
      return resolve(msg("Already the default model on this connection."));
    if (!backup && same(target, fallback) && locked("fallbackModelSelection"))
      return resolve(msg("Your organization prevents removing the duplicate fallback model."));
    const info = details(target);
    if (info?.problem) return info.problem;
    const entry = entryFor(target);
    if (entry?.snapshot.modelsRetained)
      return resolve(msg("Refresh the model list before changing this setting."));
    const id = slug(target);
    if (!options.get(target.instanceId)?.some((model) => model.slug === id && !model.isUnavailable))
      return resolve(msg("This model is hidden or unavailable. Check Manage models."));
    return null;
  }

  function plan({ key, value }: AgentDefaultChange) {
    const backup = key === "fallbackModelSelection";
    const target = backup ? value : (value ?? automatic);
    const clearDuplicate = !backup && same(target, fallback);
    const patch = backup
      ? { fallbackModelSelection: value }
      : {
          defaultModelSelection: value,
          ...(clearDuplicate ? { fallbackModelSelection: null } : {}),
        };
    return {
      key,
      patch,
      clearDuplicate,
      automatic: !backup && !value,
      primary: details(primary),
      fallback: details(fallback),
      target: details(target),
      wasAutomatic: !settings.defaultModelSelection,
      problem: issueFor(key, value),
    };
  }

  return {
    entries,
    options,
    settings,
    primary,
    fallback,
    slug,
    automatic,
    current,
    entryFor,
    locked,
    details,
    same,
    usingFallback: !!active.fallback && !details(fallback)?.problem,
    plan,
    issueFor,
  };
}

export type AgentDefaults = ReturnType<typeof agentDefaults>;
export type AgentDefaultPlan = ReturnType<AgentDefaults["plan"]>;
export type AgentDefaultInfo = NonNullable<AgentDefaultPlan["target"]>;
