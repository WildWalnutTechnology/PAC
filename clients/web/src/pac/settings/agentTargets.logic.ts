import {
  EnvironmentId,
  ProviderInstanceId,
  PROVIDER_DISPLAY_NAMES,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { pacPagePath } from "../pages.logic";
import { isPacliProvider } from "../pacli.logic";

const validInstance = Schema.is(ProviderInstanceId);
const validEnvironment = Schema.is(EnvironmentId);

export function agentInstance(rest: string, fromSearch?: unknown): ProviderInstanceId | undefined {
  const [view, detail] = rest.split("/");
  const requested =
    detail &&
    (view === "add" ||
      view === "tools" ||
      view === "models" ||
      view === "manage" ||
      view === "updates" ||
      view === "usage")
      ? detail
      : fromSearch;
  return validInstance(requested) ? requested : undefined;
}

// Reconnecting temporarily clears SettingsScope. Keep a deep link bound to its original
// computer until the selected computer and the live settings target agree.
export function agentLinkScope(
  requested: unknown,
  selected: EnvironmentId | undefined,
  connected: EnvironmentId | null,
) {
  if (!connected || (selected && connected !== selected)) return "pending";
  return requested && requested !== connected ? "different" : "ready";
}

export function agentLink(
  environmentId: EnvironmentId | null,
  rest: string,
  selected?: ProviderInstanceId,
) {
  const instance = agentInstance(rest, selected);
  const path = (rest === "models" || rest === "updates") && instance ? `${rest}/${instance}` : rest;
  return {
    to: pacPagePath("settings", `agents/${path}`),
    search: {
      ...(environmentId && (instance || rest === "updates" || rest === "add")
        ? { environmentId }
        : {}),
      ...(instance && !agentInstance(path) ? { instanceId: instance } : {}),
    },
  };
}

// Older provider links use an instance search parameter, sometimes a row hash.
export function providerSetupLink(search: Record<string, unknown>, hash: string) {
  const fromHash = hash.replace(/^#?provider-instance-/, "");
  const instance = search.instanceId ?? (fromHash !== hash ? fromHash : null);
  const environmentId = search.environmentId ?? search.machine;
  if (!validInstance(instance)) return null;
  return {
    path: `agents/tools/${instance}`,
    search: validEnvironment(environmentId) ? { environmentId } : {},
    hash: `agent-${instance}`,
  };
}

type NamedAgent = Pick<ServerProvider, "driver" | "displayName" | "instanceId">;

export function agentBrand(provider: NamedAgent) {
  return PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver;
}

function accountName(provider: NamedAgent) {
  // Pacli runs on the Pi driver but is its own CLI, not a Pi account.
  if (isPacliProvider({ ...provider, driverKind: provider.driver }))
    // oxlint-disable-next-line t3code/no-untranslated-copy -- Product name.
    return provider.displayName?.trim() || "Pacli";
  const tool = agentBrand(provider);
  const custom = provider.displayName?.trim();
  if (!custom || custom === tool) return tool;
  return custom.startsWith(`${tool} `) ? custom : `${tool} · ${custom}`;
}

export function agentLabel(provider: NamedAgent, providers: readonly NamedAgent[]) {
  const name = accountName(provider);
  return providers.some(
    (other) => other.instanceId !== provider.instanceId && accountName(other) === name,
  )
    ? `${name} · ${provider.instanceId}`
    : name;
}

export function modelTarget(providers: readonly ServerProvider[], instance: string) {
  return providers.find(
    (provider) =>
      provider.instanceId === instance &&
      provider.enabled &&
      provider.status !== "disabled" &&
      provider.availability !== "unavailable",
  );
}
