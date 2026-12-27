/** The environment a provider instance's CLI signs in with, so its login lands where it reads it. */
import type { PacT3Access } from "@t3tools/pac-aco-runtime/module.ts";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import { deriveProviderInstanceConfigMap } from "../../provider/ProviderInstanceRegistryHydration.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { resolveProviderInstanceTerminalEnvironment } from "../../terminal/Manager.ts";

/** Empty when the server runs without settings, as some tests do. */
export const makeLoginEnvironment = Effect.gen(function* () {
  const settings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const paths = yield* Effect.serviceOption(Path.Path);
  if (Option.isNone(settings) || Option.isNone(paths)) return {};
  const context = yield* Effect.context<never>();
  return {
    providerLoginEnvironment: (instanceId) =>
      Effect.runPromiseWith(context)(
        Effect.gen(function* () {
          const current = yield* settings.value.getSettings;
          const instance =
            deriveProviderInstanceConfigMap(current)[ProviderInstanceId.make(instanceId)];
          if (!instance) return undefined;
          // The same environment as this instance's sign-in terminal.
          const resolved = yield* resolveProviderInstanceTerminalEnvironment({
            deriveProviderInstanceConfigMap,
            serverSettings: settings.value,
            path: paths.value,
            rawProviderInstanceId: instanceId,
            env: undefined,
          });
          return { driver: instance.driver, ...resolved };
        }),
      ),
  } satisfies Pick<PacT3Access, "providerLoginEnvironment">;
});
