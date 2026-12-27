import {
  AuthOrchestrationOperateScope,
  sessionGrantsScope,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { useEnvironmentSessionState, usePreparedConnection } from "~/state/session";
import { openingBotSession, subscribeOpeningSession } from "../connection/initialSshSession";
import { restoringBots } from "./botSession";

// Only the live Bot document can use this grant. An answer from the RPC
// session (including a rejection) always wins over the opening HTTP check.
export function useOpeningBotGrant(id: EnvironmentId | null) {
  const prepared = Option.getOrNull(usePreparedConnection(id));
  const { data, hasError } = useEnvironmentSessionState(id);
  return useSyncExternalStore(subscribeOpeningSession, () => {
    if (!id || hasError || data) return null;
    const active = restoringBots(id);
    if (!active) return null;
    const { api, descriptor } = active;
    if (
      prepared &&
      (prepared.environmentId !== id ||
        prepared.descriptor !== descriptor ||
        prepared.target._tag !== "SshConnectionTarget" ||
        prepared.httpBaseUrl !== api.connection.baseUrl ||
        prepared.httpAuthorization?._tag !== "Bearer" ||
        `Bearer ${prepared.httpAuthorization.token}` !== api.connection.authorization)
    )
      return null;
    const session = openingBotSession(descriptor, api.connection);
    return session && sessionGrantsScope(session, AuthOrchestrationOperateScope) ? api : null;
  });
}
