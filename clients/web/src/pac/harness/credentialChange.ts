import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Equal from "effect/Equal";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { ensureLocalApi } from "~/localApi";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { managedInstanceLocks } from "~/state/managedPolicy";
import { readEnvironmentScope } from "~/state/session";
import { agentIdentity } from "../settings/agentBilling.logic";
import { agentLabel } from "../settings/agentTargets.logic";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { environmentKeyFor, hasEnvironmentKey } from "./harnessSignIn.logic";

export type CredentialAction =
  | "start"
  | "start-key"
  | "credentials"
  | "logout"
  | "continue"
  | "cancel"
  | "save"
  | "remove";
type Decision =
  | { allowed: true; instance: ProviderInstanceConfig }
  | { allowed: false; reason: string | null };

// Re-read immediately after the dialog. A credential change must never be retargeted by a
// workspace switch or overwrite an edit to the configuration made in another window.
export async function prepareCredentialChange(
  environmentId: EnvironmentId,
  computer: string,
  provider: ServerProvider,
  action: CredentialAction,
  m: MessageResolver,
): Promise<Decision> {
  const inWorkspace = captureThreadWorkspace();
  const { driver, instanceId } = provider;
  const variable = environmentKeyFor(driver)?.env;
  const ownKey = action === "remove" || action === "save";
  const directoryKey = driver === "codex" && (action === "start-key" || action === "credentials");
  const changed = {
    allowed: false,
    reason: m(msg("The connection or permissions changed. Check the account and try again.")),
  } as const;
  const read = () => {
    const live = readEnvironment(environmentId);
    const config = live?.serverConfig;
    const providers = readEnvironmentProviders(environmentId) ?? [];
    const current = providers.find((item) => item.instanceId === instanceId);
    if (
      !inWorkspace({ environmentId }) ||
      !config ||
      live?.connection.phase !== "connected" ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      !current?.enabled ||
      !current.installed ||
      current.driver !== driver ||
      current.availability === "unavailable" ||
      !isManagedDriverAllowed(config.managedPolicy, driver)
    )
      return null;
    const settings = config.settings;
    const instance = settings.providerInstances[instanceId] ?? { driver };
    const locks = managedInstanceLocks(config.managedPolicy, driver);
    if (instance.driver !== driver || instance.enabled === false) return null;
    if (ownKey) {
      if (
        !variable ||
        locks?.wholeEnvironment ||
        locks?.environmentNames.has(variable) ||
        (action === "remove" && !hasEnvironmentKey(instance, variable))
      )
        return null;
    } else if (action !== "cancel" && variable && hasEnvironmentKey(instance, variable))
      return null;
    if (action !== "cancel" && !Equal.equals(current.auth, provider.auth)) return null;
    const scope = ownKey ? [instanceId] : (current.auth.credentialScope ?? [instanceId]);
    return {
      instance,
      scope,
      name: agentLabel(current, providers),
      peers: providers
        .filter((item) => item.instanceId !== instanceId && scope.includes(item.instanceId))
        .map((item) => agentLabel(item, providers)),
      primary: settings.defaultModelSelection,
      fallback: settings.fallbackModelSelection,
    };
  };
  const target = read();
  if (!target) return changed;
  if (
    directoryKey &&
    (provider.auth.credentialScope?.length !== 1 || target.scope[0] !== instanceId)
  ) {
    return {
      allowed: false,
      reason: m(
        msg(
          "A separate Codex login directory could not be verified. Check the directory before using an API key.",
        ),
      ),
    };
  }

  const { name, primary, fallback, peers } = target;
  const clearCodexKey =
    action === "logout" &&
    driver === "codex" &&
    (provider.auth.type === "apiKey" || provider.auth.type === "api-key");
  const title =
    action === "remove" || clearCodexKey
      ? m(msg`Remove the API key for ${{ name }} on ${{ computer }}?`)
      : action === "save"
        ? m(msg`Use this API key for ${{ name }} on ${{ computer }}?`)
        : action === "logout"
          ? m(msg`Sign out of ${{ name }} on ${{ computer }}?`)
          : directoryKey && action === "credentials"
            ? m(msg`Use this API key for ${{ name }} on ${{ computer }}?`)
            : action === "start" && (provider.auth.status === "authenticated" || peers.length > 0)
              ? m(msg`Change the sign-in for ${{ name }} on ${{ computer }}?`)
              : null;
  if (title) {
    const note =
      action === "remove"
        ? m(
            msg(
              "This removes the key from this connection only. It may use the directory login again. The provider will not revoke the key.",
            ),
          )
        : action === "save"
          ? m(
              msg(
                "This key takes priority over the directory login. Existing tasks may be affected and API usage may incur charges.",
              ),
            )
          : m(
              msg(
                "This stops running sessions that use this login. Your conversation history is kept.",
              ),
            );
    const prompt = [
      title,
      agentIdentity(provider),
      note,
      clearCodexKey &&
        m(msg("Codex will clear the key from this directory. The provider will not revoke it.")),
      directoryKey &&
        m(msg("Codex will replace the login in this directory. API usage may incur charges.")),
      peers.length > 0 && m(msg`Also affects ${{ connections: peers.join(" · ") }}.`),
      !ownKey &&
        !provider.auth.credentialScope &&
        m(msg("Other configurations may use this login.")),
      primary &&
        target.scope.includes(primary.instanceId) &&
        m(msg`Used by the default model ${{ model: primary.model }}.`),
      fallback &&
        target.scope.includes(fallback.instanceId) &&
        m(msg`Used by the fallback model ${{ model: fallback.model }}.`),
    ]
      .filter(Boolean)
      .join("\n");
    if (!(await ensureLocalApi().dialogs.confirm(prompt))) return { allowed: false, reason: null };
    if (!Equal.equals(read(), target)) return changed;
  }
  return { allowed: true, instance: target.instance };
}
