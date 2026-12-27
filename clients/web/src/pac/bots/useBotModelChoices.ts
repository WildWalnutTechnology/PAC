import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId } from "@t3tools/contracts";

import { serverEnvironment } from "~/state/server";

import { botModelChoices, type BotModelChoices } from "./botModels.logic";

/** The models a bot on this computer can be set up with; empty until the computer reported them. */
export function useBotModelChoices(environmentId: EnvironmentId): BotModelChoices {
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  return botModelChoices(providers ?? [], config?.settings, resolveProviderInstanceDisplayName);
}
