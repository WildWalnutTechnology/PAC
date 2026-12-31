import { beginSubmission } from "../analytics";
import { RegistryContext } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  type EnvironmentId,
  isManagedDriverAllowed,
  type ManagedPolicySummary,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { RefreshCwIcon } from "lucide-react";
import { use, useRef, useState } from "react";

import { getProviderUpdateRunOutcome } from "~/components/ProviderUpdateLaunchNotification.logic";
import { readEnvironment } from "~/state/environments";
import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { Spinner } from "~/components/ui/spinner";
import { useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { agentLink, agentLabel } from "./agentTargets.logic";
import {
  harnessUpdateRequest,
  showHarnessUpdate,
  type HarnessUpdateRow,
  type HarnessUpdateStatus,
} from "./harnessUpdates.logic";
import {
  CopyPillButton,
  PillButton,
  SettingsBlock,
  SettingsLine,
  SettingsNote,
  StatusText,
  type PacTone,
} from "./ui";
import { UpdateIcon } from "./UpdateRows";

const TONE: Record<HarnessUpdateStatus, PacTone> = {
  checking: "off",
  ready: "warn",
  running: "ok",
  queued: "warn",
  manual: "warn",
  blocked: "warn",
  failed: "error",
  current: "ok",
  unknown: "off",
  "not-installed": "off",
  restart: "warn",
};

function updatesBusy(rows: readonly HarnessUpdateRow[], pending: ReadonlySet<ProviderDriverKind>) {
  return (
    pending.size > 0 || rows.some((row) => row.status === "running" || row.status === "queued")
  );
}

export function HarnessUpdates({
  environmentId,
  inline = false,
  rows,
}: {
  readonly environmentId: EnvironmentId;
  readonly inline?: boolean;
  readonly rows: readonly HarnessUpdateRow[];
}) {
  const gt = useGT();
  const registry = use(RegistryContext);
  const policy = useManagedPolicy(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const update = useAtomCommand(serverEnvironment.updateProvider, { reportFailure: false });
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, { reportFailure: false });
  const [checking, setChecking] = useState(false);
  const [checkMessage, setCheckMessage] = useState<string | null>(null);
  const inFlight = useRef(new Set<ProviderDriverKind>());
  const [pending, setPending] = useState<ReadonlySet<ProviderDriverKind>>(() => new Set());
  const [completed, setCompleted] = useState<ReadonlySet<ProviderDriverKind>>(() => new Set());
  const [failed, setFailed] = useState<ReadonlySet<ProviderDriverKind>>(() => new Set());
  const busy = updatesBusy(rows, pending);

  const check = async () => {
    if (checking || busy || !readEnvironmentScope(environmentId, AuthOrchestrationReadScope))
      return;
    setChecking(true);
    setCompleted(new Set());
    setCheckMessage(null);
    const result = await refresh({ environmentId, input: { refreshModels: true } });
    setChecking(false);
    if (result._tag === "Success") {
      setFailed(new Set());
      setCheckMessage(gt`Version check complete.`);
    } else if (!isAtomCommandInterrupted(result))
      setCheckMessage(gt`Could not check versions. Check the connection and try again.`);
  };

  const run = async (provider: ServerProvider) => {
    const { driver } = provider;
    if (checking || inFlight.current.has(driver)) return;
    if (
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      readEnvironment(environmentId)?.connection.phase !== "connected"
    ) {
      setCheckMessage(
        gt`Check the connection and your permission to manage Agents, then try again.`,
      );
      return;
    }
    // The status or policy can change between rendering a button and dispatching a command.
    const current = registry.get(serverEnvironment.providersValueAtom(environmentId)) ?? [];
    const currentConfig = registry.get(serverEnvironment.configValueAtom(environmentId));
    const shown = rows.find((item) => item.provider.instanceId === provider.instanceId);
    const request =
      currentConfig &&
      shown?.canUpdate &&
      harnessUpdateRequest(
        environmentId,
        provider,
        current,
        currentConfig.managedPolicy,
        currentConfig.settings.providerInstances,
        shown.binaryPath,
      );
    if (!request) {
      setCheckMessage(gt`The available versions have changed. Check again before updating.`);
      return;
    }
    inFlight.current.add(driver);
    setPending(new Set(inFlight.current));
    setFailed((previous) => {
      const next = new Set(previous);
      next.delete(driver);
      return next;
    });
    const finish = beginSubmission(environmentId, "agent_update");
    const updateProvider = async () => {
      const result = await update(request);
      const outcome = getProviderUpdateRunOutcome({
        environmentId,
        machineLabel: environmentId,
        driver,
        instanceId: provider.instanceId,
        result,
      });
      finish(
        outcome.status === "updated"
          ? "success"
          : outcome.status === "failed"
            ? "failure"
            : "cancelled",
      );
      if (outcome.status === "updated") {
        setCompleted((previous) => new Set(previous).add(driver));
      } else if (outcome.status === "failed") {
        setFailed((previous) => new Set(previous).add(driver));
      } else {
        setCheckMessage(gt`Update interrupted. Check the installed versions before retrying.`);
      }
    };
    await updateProvider().finally(() => {
      finish("failure");
      inFlight.current.delete(driver);
      setPending(new Set(inFlight.current));
    });
  };

  return (
    <HarnessUpdateList
      environmentId={environmentId}
      inline={inline}
      rows={rows}
      policy={policy}
      canManage={canManage}
      canRead={canRead}
      pending={pending}
      completed={completed}
      failed={failed}
      checking={checking}
      checkMessage={checkMessage}
      onCheck={() => void check()}
      onUpdate={(providers) => {
        setCheckMessage(null);
        if (!inFlight.current.size) setCompleted(new Set());
        for (const provider of providers) void run(provider);
      }}
    />
  );
}

/** Present only the installations and actions available on the selected computer. */
export function HarnessUpdateList({
  environmentId,
  inline = false,
  rows,
  policy,
  canManage,
  canRead,
  pending,
  completed,
  failed,
  checking,
  checkMessage,
  onCheck,
  onUpdate,
}: {
  readonly environmentId?: EnvironmentId | undefined;
  readonly inline?: boolean;
  readonly rows: readonly HarnessUpdateRow[];
  readonly policy: ManagedPolicySummary | undefined;
  readonly canManage: boolean;
  readonly canRead: boolean;
  readonly pending: ReadonlySet<ProviderDriverKind>;
  readonly completed?: ReadonlySet<ProviderDriverKind>;
  readonly failed: ReadonlySet<ProviderDriverKind>;
  readonly checking: boolean;
  readonly checkMessage: string | null;
  readonly onCheck: () => void;
  readonly onUpdate: (providers: readonly ServerProvider[]) => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const busy = updatesBusy(rows, pending);
  const allowed = (row: HarnessUpdateRow) =>
    canManage && row.canUpdate && isManagedDriverAllowed(policy, row.provider.driver);
  const available = rows.filter(showHarnessUpdate);
  const other = rows.filter((row) => !available.includes(row));
  const automatic = available.filter(allowed);
  const failedCount = rows.filter(
    (row) => row.status === "failed" || (row.canUpdate && failed.has(row.provider.driver)),
  ).length;
  const statusSummary = [
    pending.size && gt`Updating · ${{ count: pending.size }}`,
    completed?.size && gt`Updated · ${{ count: completed.size }}`,
    failedCount && gt`Failed · ${{ count: failedCount }}`,
  ]
    .filter(Boolean)
    .join("  ·  ");
  const labels: Record<HarnessUpdateStatus, string> = {
    checking: gt`Checking…`,
    ready: gt`Update available`,
    running: gt`Updating…`,
    queued: gt`Queued`,
    failed: gt`Update failed`,
    manual: gt`Manual update`,
    blocked: gt`Incompatible version`,
    current: gt`Up to date`,
    restart: gt`Restart required`,
    unknown: gt`Version not verified`,
    "not-installed": gt`Not installed`,
  };

  const renderRow = (row: HarnessUpdateRow) => {
    const { provider } = row;
    const name = row.shared
      ? (PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver)
      : agentLabel(
          provider,
          rows.map((item) => item.provider),
        );
    const status =
      pending.has(provider.driver) && row.canUpdate
        ? "running"
        : failed.has(provider.driver) && row.canUpdate
          ? "failed"
          : row.status;
    const current =
      provider.installedVersion ?? provider.version ?? provider.versionAdvisory?.currentVersion;
    const latest = provider.versionAdvisory?.latestVersion;
    const command =
      status === "manual" && provider.versionAdvisory?.canUpdate !== true
        ? provider.versionAdvisory?.updateCommand
        : null;
    const actionLabel =
      status === "failed" ? gt`Retry updating ${{ name }}` : gt`Update ${{ name }}`;
    const working = status === "running" || status === "queued";
    const viewDetails = () =>
      void navigate(agentLink(environmentId ?? null, `manage/${provider.instanceId}`));
    return (
      <div key={provider.instanceId} data-pac-settings-row="">
        <SettingsLine
          id={`agent-update-${provider.instanceId}`}
          className={inline ? "gap-x-4 border-b-0 px-5 py-4" : "py-4"}
          leading={
            inline ? (
              <UpdateIcon>
                <ProviderInstanceIcon
                  driverKind={provider.driver}
                  displayName={name}
                  className="size-5"
                />
              </UpdateIcon>
            ) : (
              <ProviderInstanceIcon
                driverKind={provider.driver}
                displayName={name}
                className="size-8"
              />
            )
          }
          title={name}
          description={
            <>
              {status === "restart" && provider.installedVersion && provider.version ? (
                <span>{gt`Installed ${{ installed: provider.installedVersion }}. Restart the Agent service still running ${{ running: provider.version }} to use the new version.`}</span>
              ) : (
                current && (
                  <span className="font-mono text-xs">
                    {current}
                    {latest &&
                      current !== latest &&
                      provider.versionAdvisory?.status === "behind_latest" &&
                      ` → ${latest}`}
                  </span>
                )
              )}
              {row.shared && (
                <div>
                  <T>Shared by multiple accounts</T>
                </div>
              )}
              {row.canUpdate && canManage && !isManagedDriverAllowed(policy, provider.driver) && (
                <div>
                  <T>Updates for this Agent are restricted by policy.</T>
                </div>
              )}
              {status === "blocked" && (
                <div>
                  <T>This release is incompatible. Keep the installed version for now.</T>
                </div>
              )}
              {status === "failed" && (
                <div>
                  <T>The update did not complete. Check the installation and try again.</T>
                </div>
              )}
              {row.message && !working && (
                <details className="mt-1">
                  <summary className="cursor-pointer text-xs">
                    <T>Technical details</T>
                  </summary>
                  <p className="select-text text-xs wrap-anywhere">{row.message}</p>
                </details>
              )}
              {status === "manual" && (
                <div>
                  <T>
                    Review the installation for this Agent and update it on the selected computer.
                  </T>
                </div>
              )}
              {command && canManage && isManagedDriverAllowed(policy, provider.driver) && (
                <div className="mt-1 flex flex-wrap items-center gap-1">
                  <code className="select-text font-mono text-xs">{command}</code>
                  <CopyPillButton text={command} compact />
                </div>
              )}
            </>
          }
          control={
            <>
              <span role="status">
                <StatusText tone={TONE[status]}>
                  {status === "unknown" && current
                    ? provider.availability === "unavailable"
                      ? gt`Agent unavailable`
                      : gt`Latest version unknown`
                    : labels[status]}
                </StatusText>
              </span>
              {working ? (
                <Spinner className="size-4" />
              ) : allowed(row) ? (
                <PillButton
                  disabled={checking}
                  className="max-w-full wrap-anywhere"
                  aria-label={actionLabel}
                  onClick={() => onUpdate([provider])}
                >
                  {status === "failed" ? <T>Retry</T> : <T>Update</T>}
                </PillButton>
              ) : status === "manual" ||
                status === "failed" ||
                status === "blocked" ||
                status === "unknown" ||
                status === "not-installed" ? (
                <PillButton
                  tone="ghost"
                  aria-label={gt`Details for ${{ name }}`}
                  onClick={viewDetails}
                >
                  <T>Details</T>
                </PillButton>
              ) : null}
            </>
          }
        />
      </div>
    );
  };

  const feedback = (
    <>
      {!canManage && (
        <SettingsNote>
          <T>You can view versions. Updating requires permission to manage Agents.</T>
        </SettingsNote>
      )}
      {(checkMessage || (!inline && statusSummary)) && (
        <div role="status" className="pt-2 text-sm text-muted-foreground">
          {checkMessage && <div>{checkMessage}</div>}
          {!inline && statusSummary}
        </div>
      )}
    </>
  );

  if (inline) {
    return (
      <>
        {(!canManage || checkMessage) && <div className="px-5 pb-3 pt-1">{feedback}</div>}
        {available.map(renderRow)}
      </>
    );
  }

  return (
    <>
      <SettingsBlock
        title={gt`Agent tool updates`}
        action={
          <>
            <PillButton tone="ghost" disabled={!canRead || checking || busy} onClick={onCheck}>
              {checking ? <Spinner /> : <RefreshCwIcon />}
              {checking ? <T>Checking…</T> : <T>Check for updates</T>}
            </PillButton>
            {automatic.length > 1 && (
              <PillButton
                tone="primary"
                disabled={busy || checking}
                onClick={() => onUpdate(automatic.map((row) => row.provider))}
              >{gt`Update ${{ count: automatic.length }} tools on this computer`}</PillButton>
            )}
          </>
        }
      >
        <div className="pb-3">
          <SettingsNote>
            <T>
              New sessions on this computer use the updated tools. This does not update PAC, ACO or
              installed apps.
            </T>
          </SettingsNote>
          {feedback}
        </div>
        {available.map(renderRow)}
        {rows.length === 0 && (
          <SettingsLine
            title={gt`No enabled Agents`}
            control={
              canManage &&
              policy?.limits?.providers?.allowedDrivers?.length !== 0 && (
                <PillButton onClick={() => void navigate(agentLink(environmentId ?? null, "add"))}>
                  <T>Add an Agent</T>
                </PillButton>
              )
            }
          />
        )}
      </SettingsBlock>
      {!!other.length && (
        <SettingsBlock title={gt`Version status`}>{other.map(renderRow)}</SettingsBlock>
      )}
    </>
  );
}
