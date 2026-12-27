import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  isManagedDriverAllowed,
  ProviderDriverKind,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import { PlusIcon, RefreshCwIcon } from "lucide-react";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { AddProviderInstanceDialog } from "~/components/settings/AddProviderInstanceDialog";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toastManager } from "~/components/ui/toast";
import { usePersistEnvironmentProviderInstanceMutation } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  isBrokenVersion,
  turnedOnInstance,
  welcomeAgentState,
} from "~/onboarding/welcomePage.logic";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { HarnessLoginStatus, HarnessSignIn } from "../../harness/HarnessSignIn";
import { duplicateCodexIds } from "../../settings/data.logic";
import { canFinishOnboardingStep } from "../onboarding.logic";
import { OnboardingFrame } from "../OnboardingFrame";
import { PAC_MONO, PacPillButton, usePacKeys } from "../PacBackdrop";
import { HarnessInstall } from "./HarnessInstall";
import { disabledHarnessLabel, harnessRows, type HarnessRow } from "./harness.logic";
import type { OnboardingStepProps } from "./types";

const ACP_REGISTRY = ProviderDriverKind.make("acpRegistry");

export function HarnessStep(props: OnboardingStepProps) {
  const gt = useGT();
  const { environmentId } = props;
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope) && canRead;
  // Built-in CLIs already have a row, even when disabled. Only ACP needs a new instance here.
  const canAddAcp =
    canManage && !!serverConfig && isManagedDriverAllowed(serverConfig.managedPolicy, ACP_REGISTRY);
  const [adding, setAdding] = useState(false);
  const [expandedId, setExpandedId] = useState<ProviderInstanceId | null>(null);
  const enabling = useRef(new Set<ProviderInstanceId>());
  const [saving, setSaving] = useState<ReadonlySet<ProviderInstanceId>>(new Set());
  const checkOnOpen = useEffectEvent(() => void refreshProviders({ environmentId, input: {} }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the computer to check its agents again when the step opens
  useEffect(() => {
    if (environmentId && canRead) checkOnOpen();
  }, [environmentId, canRead]);

  const duplicates = duplicateCodexIds(providers ?? [], serverConfig?.settings.providerInstances);
  const rows = harnessRows(
    (providers ?? []).filter(
      (provider) =>
        !duplicates.has(provider.instanceId) &&
        isManagedDriverAllowed(serverConfig?.managedPolicy, provider.driver),
    ),
    (provider) => welcomeAgentState(provider, serverConfig?.settings),
    agentName,
  );
  const ready = rows.filter((row) => row.state === "ready").length;
  const canContinue = canFinishOnboardingStep("harness", { harnessReady: ready });

  const connect = async (row: HarnessRow) => {
    if (serverConfig === null || !readEnvironmentScope(environmentId, AuthProvidersManageScope))
      return;
    const { provider } = row;
    setExpandedId(provider.instanceId);
    if (row.state !== "disabled" || enabling.current.has(provider.instanceId)) return;
    const instance = serverConfig.settings.providerInstances[provider.instanceId] ?? {
      driver: provider.driver,
    };
    enabling.current.add(provider.instanceId);
    setSaving(new Set(enabling.current));
    const result = await persist({
      operation: "upsert",
      instanceId: provider.instanceId,
      instance: turnedOnInstance(instance),
    });
    enabling.current.delete(provider.instanceId);
    setSaving(new Set(enabling.current));
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const cause = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not turn on ${{ agent: row.name }}`,
          ...(cause instanceof Error ? { description: cause.message } : {}),
        });
      }
      return;
    }
    void refreshProviders({ environmentId, input: { instanceId: provider.instanceId } });
  };

  const next = () => void props.complete("done");
  usePacKeys(
    adding && canAddAcp
      ? []
      : [
          { key: "Enter", run: next, disabled: !canContinue || props.busy },
          { key: "ArrowLeft", run: () => props.back?.(), disabled: props.back === null },
        ],
  );

  return (
    <OnboardingFrame
      scrollBody
      back={props.back}
      title={gt`Connect your coding agent`}
      subtitle={gt`You can use the desktop and files now. Connect an agent here or later in Settings to start a session.`}
      headerAction={
        <div className="flex items-center gap-2">
          {canAddAcp && (
            <PacPillButton variant="outline" onClick={() => setAdding(true)}>
              <PlusIcon size={15} aria-hidden />
              {gt`Add an ACP Agent`}
            </PacPillButton>
          )}
          <Tooltip>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  onClick={() => void refreshProviders({ environmentId, input: {} })}
                  disabled={!canRead}
                  aria-label={gt`Check CLI connections`}
                  className="grid size-10 place-items-center rounded-full border border-pac-fg/20 bg-pac-base/55 text-pac-muted backdrop-blur-md hover:text-pac-fg focus-visible:outline-pac-focus"
                />
              }
            >
              <RefreshCwIcon size={14} aria-hidden />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{gt`Check CLI connections`}</TooltipPopup>
          </Tooltip>
        </div>
      }
      actions={
        <PacPillButton variant="primary" disabled={!canContinue || props.busy} onClick={next}>
          {gt`Next step`}
        </PacPillButton>
      }
    >
      <div role="list" aria-label={gt`Harness`} className="grid min-w-0 gap-2 p-px">
        {providers === null || providers === undefined ? (
          <p className={cn(PAC_MONO, "px-4 text-sm leading-11 text-pac-muted")}>
            <T>Checking agents…</T>
          </p>
        ) : null}
        {rows.map((row) => {
          const id = row.provider.instanceId;
          const inlineInstall =
            canManage &&
            !!serverConfig &&
            row.provider.setup?.canInstall === true &&
            (row.state === "install" || row.state === "checking");
          const needsSetup =
            row.state === "signIn" || row.state === "install" || row.state === "attention";
          const expanded = !inlineInstall && expandedId === id && needsSetup;
          const action =
            row.state === "signIn"
              ? gt`Sign in`
              : row.state === "install"
                ? gt`Install`
                : row.state === "attention"
                  ? gt`Details`
                  : gt`Connect`;
          return (
            <div
              key={row.provider.instanceId}
              role="listitem"
              className={cn(
                "rounded-xl border bg-pac-base/50 backdrop-blur-sm",
                expanded ? "border-pac-fg/25" : "border-pac-fg/15",
              )}
            >
              <div className="flex min-h-16 flex-wrap items-center gap-3 px-4 py-2.5">
                <ProviderInstanceIcon
                  driverKind={row.provider.driver}
                  displayName={row.name}
                  showBadge={false}
                  className="size-8 shrink-0"
                  iconClassName="size-5"
                />
                <div className="flex min-w-0 flex-1 flex-col gap-y-1.5 sm:flex-row sm:items-center sm:gap-x-3">
                  <div className={cn("min-w-0", inlineInstall ? "sm:w-32" : "flex-1")}>
                    <div className="truncate text-sm font-semibold">{row.name}</div>
                    {row.account && (
                      <div className="truncate text-xs text-pac-muted">{row.account}</div>
                    )}
                  </div>
                  {inlineInstall ? (
                    <HarnessInstall key={environmentId} row={row} environmentId={environmentId} />
                  ) : saving.has(id) ? (
                    <span role="status" className="text-xs text-pac-muted">{gt`Checking…`}</span>
                  ) : expanded && row.state === "install" ? null : (
                    <span className="text-xs text-pac-muted">
                      <HarnessLoginStatus environmentId={environmentId} provider={row.provider}>
                        <HarnessStatus row={row} />
                      </HarnessLoginStatus>
                    </span>
                  )}
                </div>
                {!inlineInstall &&
                  !saving.has(id) &&
                  row.state !== "ready" &&
                  row.state !== "checking" &&
                  canManage && (
                    <PacPillButton
                      variant="outline"
                      disabled={!serverConfig}
                      onClick={() => (expanded ? setExpandedId(null) : void connect(row))}
                    >
                      {expanded ? (
                        gt`Close`
                      ) : (
                        <HarnessLoginStatus
                          action
                          environmentId={environmentId}
                          provider={row.provider}
                        >
                          {action}
                        </HarnessLoginStatus>
                      )}
                      <span className="sr-only"> {row.name}</span>
                    </PacPillButton>
                  )}
              </div>
              {expanded && canManage && (
                <div className="border-t border-pac-fg/8 px-4 py-3 text-sm">
                  {isBrokenVersion(row.provider) ? (
                    gt`Needs an update`
                  ) : (
                    <HarnessSignIn
                      api={props.api}
                      environmentId={environmentId}
                      computerLabel={props.computerLabel}
                      provider={row.provider}
                      autoStart={row.state === "signIn"}
                    />
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {!canManage ? (
        <p className="mt-3 px-4 text-xs text-pac-muted">
          <T>This connection cannot manage agents.</T>
        </p>
      ) : null}
      {adding && canAddAcp && (
        <AddProviderInstanceDialog
          open
          pacDriver={ACP_REGISTRY}
          showMoreProviders
          environmentId={environmentId}
          environmentLabel={props.computerLabel}
          onOpenChange={setAdding}
          onCreated={() => void refreshProviders({ environmentId, input: {} })}
        />
      )}
    </OnboardingFrame>
  );
}

function HarnessStatus({ row }: { readonly row: HarnessRow }) {
  const gt = useGT();
  switch (row.state) {
    case "ready":
      return (
        <>
          <span aria-hidden className="me-1.5 inline-block size-1.5 rounded-full bg-pac-ok" />
          {row.signedIn ? gt`Signed in` : gt({ context: "agent status" })`Ready`}
        </>
      );
    case "signIn":
      return <>● {gt`Not signed in`}</>;
    case "install":
      return <span className="text-pac-muted">○ {gt`Not installed`}</span>;
    case "disabled":
      return (
        <span className="text-pac-muted">
          ○{" "}
          {disabledHarnessLabel(row.provider) === "available"
            ? gt`Available`
            : gt({ context: "agent status: turned off on this computer" })`Off`}
        </span>
      );
    case "checking":
      return <span className="text-pac-muted">… {gt`Checking…`}</span>;
    case "attention":
      return <span className="text-pac-warn-text">▲ {gt`Needs attention`}</span>;
  }
}
