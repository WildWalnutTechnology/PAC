import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef } from "react";

import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { outdatedSignIns, type SeenLogins } from "./agentAccounts.logic";

/** Signing one account in or out updates the others that use the same login. */
export function useSharedSignInRefresh(
  environmentId: EnvironmentId | null,
  providers: readonly ServerProvider[],
) {
  const { target } = useSettingsScope();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const last = useRef<{ environmentId: EnvironmentId; seen: SeenLogins } | null>(null);
  const sync = useEffectEvent((id: EnvironmentId | null, current: readonly ServerProvider[]) => {
    const instances = target?.settings.providerInstances;
    // Without the settings every account of an Agent would seem to share one login.
    if (!id || !current.length || !instances) return;
    const { seen, outdated } = outdatedSignIns(
      last.current?.environmentId === id ? last.current.seen : null,
      current,
      instances,
    );
    last.current = { environmentId: id, seen };
    if (!readEnvironmentScope(id, AuthOrchestrationReadScope)) return;
    for (const instanceId of outdated)
      void refreshProviders({ environmentId: id, input: { instanceId, refreshModels: true } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server publishes a sign-in or sign-out for one account only
  useEffect(() => {
    sync(environmentId, providers);
  }, [environmentId, providers]);
}
