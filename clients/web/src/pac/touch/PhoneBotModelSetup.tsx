import {
  AuthProvidersManageScope,
  type EnvironmentId,
  isManagedDriverAllowed,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { Fragment, lazy, Suspense, useState } from "react";
import { useEnvironment, useEnvironmentProviders } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentScope } from "~/state/session";
import { agentLabel } from "../settings/agentTargets.logic";
import { harnessState } from "../settings/data.logic";
import { usePacApiFor } from "../usePacApi";

const AddProvider = lazy(async () => ({
  default: (await import("~/components/chat/ComposerAddProviderDialog")).ComposerAddProviderDialog,
}));
const SignIn = lazy(async () => ({
  default: (await import("../harness/HarnessSignIn")).HarnessSignIn,
}));

/** Set up the current computer without unmounting the assistant's name, role and instructions. */
export function PhoneBotModelSetup({
  environmentId,
  empty,
}: {
  environmentId: EnvironmentId;
  empty: boolean;
}) {
  const gt = useGT();
  const api = usePacApiFor(environmentId);
  const providers = useEnvironmentProviders().get(environmentId);
  const computer = useEnvironment(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const policy = useManagedPolicy(environmentId);
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const mayAdd = canManage && policy?.limits?.providers?.allowedDrivers?.length !== 0;
  if (!empty && !adding) return null;
  if (!providers) return <p role="status" data-bot-empty="">{gt`Loading…`}</p>;
  if (!canManage)
    return <p data-bot-empty="">{gt`Only an administrator can change these Agent settings.`}</p>;

  return (
    <Suspense fallback={<p role="status" data-bot-empty="">{gt`Loading…`}</p>}>
      {empty && (
        <>
          <p role="status" className="py-4 text-muted-foreground">{gt`No models available`}</p>
          {providers.map((provider) => {
            if (!isManagedDriverAllowed(policy, provider.driver)) return null;
            const state = harnessState(provider);
            if (state !== "signed-out" && state !== "not-installed") return null;
            const isExpanded = expanded === provider.instanceId;
            const Icon = isExpanded ? ChevronDownIcon : ChevronRightIcon;
            return (
              <Fragment key={provider.instanceId}>
                <button
                  type="button"
                  aria-expanded={isExpanded}
                  onClick={() => setExpanded(isExpanded ? null : provider.instanceId)}
                >
                  <span className="min-w-0 flex-1 truncate">{agentLabel(provider, providers)}</span>
                  <Icon aria-hidden size={18} />
                </button>
                {isExpanded && (
                  <SignIn
                    api={api}
                    environmentId={environmentId}
                    computerLabel={computer?.label ?? ""}
                    provider={provider}
                  />
                )}
              </Fragment>
            );
          })}
          {mayAdd && (
            <button
              type="button"
              className="text-(--pac-touch-blue)"
              onClick={() => setAdding(true)}
            >{gt`Add provider`}</button>
          )}
        </>
      )}
      {mayAdd && adding && (
        <AddProvider environmentId={environmentId} onClose={() => setAdding(false)} />
      )}
    </Suspense>
  );
}
