// oxlint-disable effecttsgo/node-builtin-import -- Checks the launcher ACO installed, once at start.
// Pacli uses the Pi driver with its own data folder. Preserve user settings on launcher upgrades.
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts";
import { findPacliLauncher, pacliLaunchers } from "@t3tools/pac-aco-runtime/bots/pacli.ts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as NodePath from "node:path";

import * as ServerSettings from "../serverSettings.ts";

export const PACLI_INSTANCE_ID = ProviderInstanceId.make("pacli");
const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

/** The instance to store, or undefined when the stored one is already right or is not ACO's. */
export function pacliInstance(
  home: string,
  binaryPath: string,
  existing: ProviderInstanceConfig | undefined,
): ProviderInstanceConfig | undefined {
  const agentDir = NodePath.join(home, ".pacli");
  const variable = { name: AGENT_DIR_ENV, value: agentDir, sensitive: false };
  if (!existing)
    return {
      driver: ProviderDriverKind.make("pi"),
      displayName: "Pacli",
      enabled: true,
      environment: [variable],
      config: { binaryPath },
    };
  const config = existing.config as Record<string, unknown> | undefined;
  // Someone else's engine under this name: leave it alone.
  const known = [...pacliLaunchers(home), binaryPath];
  if (existing.driver !== "pi" || !known.some((path) => path === config?.binaryPath))
    return undefined;
  const environment = existing.environment ?? [];
  const hasAgentDir = environment.some((entry) => entry.name === AGENT_DIR_ENV);
  if (hasAgentDir && config?.binaryPath === binaryPath) return undefined;
  return {
    ...existing,
    environment: hasAgentDir ? environment : [...environment, variable],
    config: { ...config, binaryPath },
  };
}

export const ensurePacliInstance = Effect.fn("Pac.ensurePacliInstance")(
  function* (home: string, launchers: readonly string[] = pacliLaunchers(home)) {
    const binaryPath = findPacliLauncher(launchers);
    if (!binaryPath) return;
    const settings = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
    );
    if (!settings) return;
    const current = yield* settings.getSettings;
    const stored = Object.hasOwn(current.providerInstances, PACLI_INSTANCE_ID)
      ? current.providerInstances[PACLI_INSTANCE_ID]
      : undefined;
    const instance = pacliInstance(home, binaryPath, stored);
    if (!instance) return;
    yield* settings.updateProviderInstance({
      operation: "upsert",
      instanceId: PACLI_INSTANCE_ID,
      instance,
    });
    yield* Effect.logInfo("[pac] Pacli agent registered", { added: !stored });
  },
  Effect.catchCause((cause) => Effect.logWarning("[pac] Pacli agent not registered", { cause })),
);
