import { trackScopedSubmission } from "../submissionAnalytics";
import { RegistryContext } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT, T } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { use, useState } from "react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { usePersistEnvironmentProviderInstanceMutation } from "~/hooks/useSettings";
import { turnedOnInstance } from "~/onboarding/welcomePage.logic";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { PillButton } from "./ui";
import { harnessState } from "./data.logic";

interface AgentActionProps {
  readonly provider: ServerProvider;
  readonly environmentId: EnvironmentId;
  readonly name: string;
}

export function AgentRefreshButton(props: {
  readonly label: string;
  readonly refreshing: boolean;
  readonly disabled: boolean;
  readonly onRefresh: () => void;
}) {
  const gt = useGT();
  const label = props.refreshing ? gt`Refreshing…` : props.label;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <PillButton
            tone="ghost"
            className="@max-[28rem]:min-w-11 @max-[28rem]:px-2"
            disabled={props.disabled || props.refreshing}
            onClick={props.onRefresh}
          />
        }
      >
        <RefreshCwIcon className={props.refreshing ? "motion-safe:animate-spin" : undefined} />
        <span className="@max-[28rem]:sr-only">{label}</span>
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

export function EnableAgent({
  provider,
  environmentId,
  name,
  onEnabled,
}: AgentActionProps & {
  readonly onEnabled?: () => void;
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const allowed = isManagedDriverAllowed(useManagedPolicy(environmentId), provider.driver);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  if (!canManage || !allowed || provider.driver === "grok") {
    return <span className="text-xs text-muted-foreground">{gt`Cannot be enabled here`}</span>;
  }
  const enable = async () => {
    if (pending) return;
    const { instanceId, driver } = provider;
    const config = registry.get(serverEnvironment.configValueAtom(environmentId));
    const instance = config?.settings.providerInstances[instanceId];
    const live = readEnvironmentProviders(environmentId)?.find(
      (item) => item.instanceId === instanceId,
    );
    if (
      !config ||
      (instance && instance.driver !== driver) ||
      !live ||
      live.driver !== driver ||
      harnessState(live) !== "disabled" ||
      !isManagedDriverAllowed(config.managedPolicy, driver) ||
      readEnvironment(environmentId)?.connection.phase !== "connected" ||
      !readEnvironmentScope(environmentId, AuthProvidersManageScope)
    ) {
      setFailed(true);
      return;
    }
    setPending(true);
    setFailed(false);
    const result = await trackScopedSubmission(
      environmentId,
      "agent_enable",
      () =>
        persist({
          operation: "upsert",
          instanceId,
          instance: turnedOnInstance(instance ?? { driver }),
        }),
      (value) => value._tag === "Success",
    );
    setPending(false);
    if (result._tag === "Success") onEnabled?.();
    else if (!isAtomCommandInterrupted(result)) setFailed(true);
  };
  return (
    <>
      {failed && (
        <span
          className="text-xs text-destructive"
          role="alert"
        >{gt`Could not enable this Agent. Refresh its status and try again.`}</span>
      )}
      <PillButton
        disabled={pending}
        aria-label={gt`Enable ${{ name }}`}
        onClick={() => void enable()}
      >
        {pending ? <T>Enabling…</T> : <T>Enable</T>}
      </PillButton>
    </>
  );
}
