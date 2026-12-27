import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { ensureLocalApi } from "~/localApi";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { readEnvironmentScope } from "~/state/session";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { agentLabel } from "./agentTargets.logic";
import { usesDirectorySignIn } from "./agentBilling.logic";

type Action = "disable" | "remove" | "reset";

export function configurationImpact(
  settings: ServerSettings,
  providers: readonly ServerProvider[],
  id: ProviderInstanceId,
) {
  const provider = providers.find((item) => item.instanceId === id);
  const projects = Object.entries(settings.projectSettingsOverrides).filter(
    ([, project]) =>
      project.providerInstances?.[id] !== undefined ||
      [
        project.defaultModelSelection,
        project.textGenerationModelSelection,
        project.sourceControlWriterModelSelection,
        project.reviewGuideModelSelection,
      ].some((item) => item?.instanceId === id),
  );
  const otherUses = [
    settings.textGenerationModelSelection,
    settings.sourceControlWriterModelSelection,
    settings.reviewGuideModelSelection,
  ].some((item) => item?.instanceId === id);
  const shared =
    provider && usesDirectorySignIn(provider)
      ? providers
          .filter(
            (item) =>
              item.instanceId !== id &&
              item.driver === provider.driver &&
              item.enabled &&
              usesDirectorySignIn(item) &&
              provider.auth.credentialScope?.includes(item.instanceId),
          )
          .map((item) => agentLabel(item, providers))
      : [];
  return {
    name: provider ? agentLabel(provider, providers) : id,
    defaultModel:
      settings.defaultModelSelection?.instanceId === id
        ? settings.defaultModelSelection.model
        : undefined,
    fallback:
      settings.fallbackModelSelection?.instanceId === id
        ? settings.fallbackModelSelection.model
        : undefined,
    otherUses,
    projects: projects.map(([projectId]) => projectId),
    shared,
  };
}

export async function confirmAgentConfiguration(
  action: Action,
  environmentId: EnvironmentId,
  computer: string,
  id: ProviderInstanceId,
  expected: ProviderInstanceConfig,
  m: MessageResolver,
  turnsOff = false,
) {
  const workspace = captureThreadWorkspace();
  const state = () => {
    const env = readEnvironment(environmentId);
    const config = env?.serverConfig;
    if (
      !workspace({ environmentId }) ||
      !config ||
      env.connection.phase !== "connected" ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      !isManagedDriverAllowed(config.managedPolicy, expected.driver)
    )
      return null;
    const instance = config.settings.providerInstances[id] ?? { driver: expected.driver };
    const providers = readEnvironmentProviders(environmentId) ?? [];
    const current = providers.find((provider) => provider.instanceId === id);
    if (!current || current.driver !== expected.driver || !Equal.equals(instance, expected))
      return null;
    return {
      impact: configurationImpact(config.settings, providers, id),
      instance,
      auth: current.auth,
      paths: current.runtimePaths,
      policy: config.managedPolicy,
      canWrite: readEnvironmentScope(environmentId, AuthSettingsWriteScope),
    };
  };
  const before = state();
  if (!before) return "changed";
  const { name, defaultModel, fallback, otherUses, projects, shared } = before.impact;
  const title =
    action === "disable"
      ? m(msg`Disable ${{ name }} on ${{ computer }}?`)
      : action === "reset"
        ? m(msg`Reset ${{ name }} on ${{ computer }}?`)
        : m(msg`Delete the ${{ name }} configuration on ${{ computer }}?`);
  const registry =
    expected.driver === "acpRegistry" &&
    typeof expected.config === "object" &&
    expected.config !== null &&
    (!("source" in expected.config) || expected.config.source !== "local") &&
    "agentId" in expected.config &&
    !!expected.config.agentId;
  const lines = [
    title,
    action === "disable"
      ? m(msg("The settings and sign-in are kept. You can enable this connection again."))
      : m(
          msg(
            "This removes saved settings, including custom paths and keys stored in this configuration. It does not sign out of the CLI or revoke provider keys.",
          ),
        ),
    turnsOff && m(msg("It will also be turned off.")),
    action === "remove" &&
      registry &&
      m(
        msg(
          "If no other configuration uses this Agent, PAC will also try to uninstall its managed files.",
        ),
      ),
    defaultModel && m(msg`Used by the default model ${{ model: defaultModel }}.`),
    fallback && m(msg`Used by the fallback model ${{ model: fallback }}.`),
    otherUses && m(msg("Check the text generator settings that use this connection.")),
    projects.length > 0 &&
      m(msg`${{ count: projects.length }} projects have settings for this connection.`),
    shared.length > 0 && m(msg`${{ names: shared.join(" · ") }} will keep the shared sign-in.`),
    (defaultModel || fallback) &&
      m(msg("Choose another model in Defaults & permissions if this one becomes unavailable.")),
  ];
  if (
    !(await ensureLocalApi().dialogs.confirm(lines.filter(Boolean).join("\n"), {
      variant: "destructive",
    }))
  )
    return "cancel";
  return Equal.equals(before, state()) ? "confirmed" : "changed";
}
