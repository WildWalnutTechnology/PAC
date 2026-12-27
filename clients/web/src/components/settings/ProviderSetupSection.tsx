// PAC: share installation progress and in-flight controls with onboarding.
import { InstallationProgress } from "~/pac/harness/InstallationProgress";
import { useProviderInstallation } from "~/pac/harness/useProviderInstallation";
import {
  ANTIGRAVITY_AUTH_METHODS,
  type AntigravityAuthMethod,
  type EnvironmentId,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { T, useGT, useMessages } from "gt-react";
import { Trash2Icon } from "lucide-react";

import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Button } from "../ui/button";
import { SettingsRow } from "./settingsLayout";
import { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { textDirection } from "~/textDirection";

interface ProviderSetupSectionProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider | undefined;
  readonly binaryPath?: string | undefined;
  readonly authMethod?: AntigravityAuthMethod | undefined;
  readonly enabled: boolean;
  readonly readOnly: boolean;
  readonly onEnable: () => void;
  // The name the user sees, such as "Antigravity" or "Claude Code".
  readonly displayName: string;
  // Antigravity can also download a runtime T3 Code manages, next to a CLI on PATH.
  readonly managedRuntime?: boolean;
}

export function readAntigravityAuthMethod(config: unknown): AntigravityAuthMethod {
  const value =
    config !== null && typeof config === "object" && "authMethod" in config
      ? config.authMethod
      : undefined;
  return (
    ANTIGRAVITY_AUTH_METHODS.find((method) => method.value === value)?.value ?? "oauth-personal"
  );
}

/** Install and sign-in for a provider that reports it can install itself, as Antigravity does. */
export function ProviderSetupSection(props: ProviderSetupSectionProps) {
  const gt = useGT();
  const name = props.displayName;
  return (
    <section
      aria-label={gt`${{ name }} setup`}
      className="@container/setup divide-y divide-border/50 text-xs [&_[data-slot=settings-row]]:rounded-none"
    >
      <SettingsRow
        className="@max-lg/setup:[&>div:first-child]:flex @max-lg/setup:[&>div:first-child]:items-stretch @max-lg/setup:[&>div:first-child]:gap-3"
        title={gt`Environment`}
        description={gt`Device that runs this provider.`}
        control={
          <div className="flex min-w-0 flex-col gap-2 sm:items-end">
            <span
              className="text-muted-foreground [overflow-wrap:anywhere]"
              dir={textDirection(props.environmentLabel)}
            >
              {props.environmentLabel}
            </span>
            {!props.enabled && !props.readOnly ? (
              <Button size="sm" variant="outline" onClick={props.onEnable}>
                {gt`Enable ${{ name }}`}
              </Button>
            ) : null}
          </div>
        }
      />
      {props.readOnly ? (
        <SettingsRow title={gt`Setup unavailable`} description={gt`Provider setup is read-only.`} />
      ) : props.provider?.setup === undefined ? (
        <SettingsRow
          title={gt`Update required`}
          description={gt`Update this environment to manage ${{ name }}.`}
        />
      ) : (
        <ProviderSetupActions
          key={`${props.environmentId}:${props.instanceId}`}
          environmentId={props.environmentId}
          environmentLabel={props.environmentLabel}
          instanceId={props.instanceId}
          provider={props.provider}
          binaryPath={props.binaryPath}
          authMethod={props.authMethod ?? "oauth-personal"}
          enabled={props.enabled}
          name={name}
          managedRuntime={props.managedRuntime ?? false}
        />
      )}
    </section>
  );
}

function ProviderSetupActions({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  enabled,
  binaryPath,
  name,
  managedRuntime,
}: Pick<
  ProviderSetupSectionProps,
  "environmentId" | "environmentLabel" | "instanceId" | "enabled" | "binaryPath"
> & {
  readonly provider: ServerProvider;
  readonly authMethod: AntigravityAuthMethod;
  readonly name: string;
  readonly managedRuntime: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const target = { environmentId, input: { instanceId } };
  const authQuery = useEnvironmentQuery(serverEnvironment.providerAuthState(target), m);
  const {
    query: installQuery,
    installation,
    error,
    pending,
    run,
    confirmed,
    canCancel,
    waiting,
    installActive,
  } = useProviderInstallation(environmentId, instanceId, provider);
  const auth = authQuery.data;
  const authActive =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const usesCustomBinary = Boolean(binaryPath?.trim());
  // PAC: an enabled instance's probe supersedes the driver's last successful installation.
  const installed =
    provider.installed ||
    confirmed ||
    (!enabled &&
      !usesCustomBinary &&
      installation?.canRemove &&
      installation.installedVersion != null);
  const installedVersion =
    installed || installation?.canRemove ? installation?.installedVersion : null;
  const queryError = authQuery.error ?? installQuery.error;
  const actionsDisabled = pending !== null || queryError !== null || installation === null;
  const installationStatusMessage =
    installation === null
      ? gt`Checking ${{ name }}.`
      : installation.phase === "failed"
        ? gt`Install failed.`
        : installation.phase === "cancelled"
          ? gt`Cancelled`
          : installed
            ? gt`Installed.`
            : usesCustomBinary
              ? enabled
                ? gt`The configured ${{ name }} binary is unavailable.`
                : gt`The configured ${{ name }} binary has not been checked.`
              : installation?.totalBytes
                ? gt`${{ size: Math.ceil(installation.totalBytes / 1_000_000) }} MB download.`
                : gt`Not installed.`;

  async function removeRuntime() {
    const confirmed = await ensureLocalApi().dialogs.confirm(
      gt`Remove the downloaded Antigravity runtime from ${{ environment: environmentLabel }}? Google sign-in and thread history are kept.`,
    );
    if (confirmed) {
      await run("remove");
    }
  }

  return (
    <div className="divide-y divide-border/50">
      {/* Keep the live region first so sibling divider rules do not add a divider after the last visible
       * row. */}
      <p className="sr-only" role="status">
        {pending === "remove" ? gt`Removing runtime` : null}
      </p>
      <SettingsRow
        title={gt`Runtime`}
        className="@max-lg/setup:[&>div:first-child]:flex @max-lg/setup:[&>div:first-child]:items-stretch @max-lg/setup:[&>div:first-child]:gap-3"
        description={gt`Install and manage ${{ name }}.`}
        status={
          <div className="space-y-2">
            {usesCustomBinary ? (
              <p className="text-muted-foreground">
                <T>Uses the custom binary path below. Installation keeps that path.</T>
              </p>
            ) : null}
            {!installed && !provider.setup?.canInstall && !usesCustomBinary ? (
              <p className="text-muted-foreground">
                <T>
                  Automatic installation unavailable. Set a binary path or use another environment.
                </T>
              </p>
            ) : null}
          </div>
        }
        control={
          <div className="flex w-full min-w-0 flex-col gap-2 @min-[32rem]/settings-row:w-56 @min-[32rem]/settings-row:text-right">
            {installActive ? (
              <InstallationProgress
                name={name}
                installation={installation}
                starting={pending === "start"}
                cancelling={pending === "cancel"}
                waiting={waiting}
              />
            ) : (
              <p role="status" className="min-h-4 text-muted-foreground tabular-nums">
                {installationStatusMessage}
              </p>
            )}
            {!installActive &&
            (installed || installation?.phase !== "succeeded") &&
            installation?.message &&
            installation.message !== installationStatusMessage ? (
              <p className="text-muted-foreground [overflow-wrap:anywhere]">
                {installation.message}
              </p>
            ) : null}
            <div className="grid min-h-7 grid-cols-[1.75rem_minmax(0,1fr)] gap-2">
              <div className="col-start-2 row-start-1 grid">
                {canCancel ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionsDisabled}
                    onClick={() => void run("cancel")}
                  >
                    <T>Cancel installation</T>
                  </Button>
                ) : !installActive &&
                  !confirmed &&
                  provider.setup?.canInstall &&
                  !usesCustomBinary &&
                  (managedRuntime ||
                    !installed ||
                    // The vendor scripts (Claude Code, and Codex outside ChatGPT account mode)
                    // stop at an installed CLI, so they cannot reinstall it.
                    (installedVersion &&
                      provider.driver !== "claudeAgent" &&
                      provider.driver !== "codex")) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={actionsDisabled || authActive}
                    onClick={() => void run("start")}
                  >
                    {installedVersion
                      ? installation?.version && installation.version !== installedVersion
                        ? gt`Update ${{ name }}`
                        : gt`Reinstall ${{ name }}`
                      : installation?.phase === "failed" || installation?.phase === "cancelled"
                        ? gt`Retry installation`
                        : installed
                          ? gt`Install managed runtime`
                          : gt`Install ${{ name }}`}
                  </Button>
                ) : null}
              </div>
              {installation?.canRemove && !installActive ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="col-start-1 row-start-1"
                      aria-label={gt`Remove downloaded runtime`}
                      disabled={actionsDisabled || authActive}
                      onClick={() => void removeRuntime()}
                    />
                  }
                  label={
                    <>
                      <T>Remove downloaded runtime</T>
                    </>
                  }
                >
                  <Trash2Icon className="size-3.5" />
                </SharedTooltipTrigger>
              ) : null}
            </div>
          </div>
        }
      />

      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel={environmentLabel}
        instanceId={instanceId}
        provider={provider}
        readOnly={false}
      />

      {error || queryError ? (
        <div className="grid gap-2 px-3 py-3 sm:px-4">
          <p role="alert" className="text-destructive [overflow-wrap:anywhere]">
            {error ?? queryError}
          </p>
          {queryError ? (
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={() => {
                authQuery.refresh();
                installQuery.refresh();
              }}
            >
              <T>Retry setup status</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
