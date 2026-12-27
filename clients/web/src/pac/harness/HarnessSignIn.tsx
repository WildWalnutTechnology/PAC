import { appUsage } from "../analytics";
import { part, plural } from "gt-react";
/**
 * Install and sign in one Harness CLI on a computer (onboarding Harness step, 设置 · Harness CLI).
 * Device and paste logins run the CLI's own login on the computer (apps/server/src/pac/harness)
 * and show its link and code here; menu-driven logins open T3's terminal on the computer with the
 * command typed and a line saying what to do; providers with T3's own sign-in use T3's section.
 */
import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationReadScope,
  AuthProvidersManageScope,
  AuthTerminalOperateScope,
  type EnvironmentId,
  type ServerProvider,
} from "@t3tools/contracts";
import { harnessCliFor, type PacCliEnvKey, type PacHarnessCli } from "@t3tools/pac-contracts";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { useStore } from "zustand";
import { PacMorphIcon } from "~/pac/PacMorphIcon";

import { isWebUrl } from "~/browser/webUrl";
import { AgentInstallTerminal } from "~/components/onboarding/WelcomePage";
import { ProviderAuthenticationSection } from "~/components/settings/ProviderAuthenticationSection";
import {
  ProviderSetupSection,
  readAntigravityAuthMethod,
} from "~/components/settings/ProviderSetupSection";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { usePersistEnvironmentProviderInstanceMutation } from "~/hooks/useSettings";
import { ensureLocalApi } from "~/localApi";
import { turnedOnInstance } from "~/onboarding/welcomePage.logic";
import { managedInstanceLocks, useManagedPolicy } from "~/state/managedPolicy";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import type { PacApi } from "../api";
import {
  environmentKeyFor,
  hasEnvironmentKey,
  loginCommand,
  signInMethod,
  usesProviderSetupSection,
  withEnvironmentKey,
  withoutEnvironmentKey,
} from "./harnessSignIn.logic";

import { prepareCredentialChange } from "./credentialChange";
import { readEnvironment, readEnvironmentProviders } from "~/state/environments";
import { agentCheckFailure, agentIdentity } from "../settings/agentBilling.logic";
import { captureThreadWorkspace } from "../workspace/threadUndo";
import { ProgressBar } from "../updates/UpdateProgress";
import { useCheckInstallation, type InstallCheck } from "./useProviderInstallation";
import { StatusText } from "../settings/ui";
import { pacApiFor } from "../usePacApi";
import {
  harnessLoginSession,
  type HarnessLoginSession,
  type LoginView,
} from "./harnessLoginSession";
import { SignInBrowserPanel, usePacBrowserSignInAvailable } from "./SignInBrowserPanel";
import { pacBrowserLabel, providerLocalBrowserLabel } from "../workspace/panelSurfaces";

function progressLabel(phase: LoginView["phase"], gt: ReturnType<typeof useGT>) {
  switch (phase) {
    case "starting":
      return gt`Starting sign-in…`;
    case "authorize":
      return gt`Waiting for browser authorization`;
    case "checking":
      return gt`Checking sign-in…`;
    case "reconnecting":
      return gt`Waiting for the computer to reconnect`;
    case "unconfirmed":
      return gt`Sign-in not yet confirmed`;
    case "failed":
      return gt`Sign-in failed`;
    case "idle":
      return null;
  }
}

export function HarnessLoginStatus(props: {
  environmentId: string;
  provider: ServerProvider;
  children: ReactNode;
  action?: boolean;
}) {
  const gt = useGT();
  const session = harnessLoginSession(props.environmentId, props.provider.instanceId);
  const phase = useStore(session.store, (view) => view.phase);
  const authenticated = props.provider.auth.status === "authenticated";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clear the pending check when the provider publishes its authenticated snapshot
  useEffect(() => {
    if (authenticated && phase !== "idle") session.confirmed();
  }, [authenticated, phase, session]);
  const label = authenticated && phase === "unconfirmed" ? null : progressLabel(phase, gt);
  if (props.action) return label ? gt`Details` : props.children;
  return (
    <span role="status">
      {label ? (
        <StatusText tone={phase === "failed" ? "error" : "warn"}>{label}</StatusText>
      ) : (
        props.children
      )}
    </span>
  );
}

function failureHint(
  reason: LoginView["failure"],
  gt: ReturnType<typeof useGT>,
  name: string,
  computer: string,
) {
  switch (reason) {
    case "inProgress":
      return gt`Another sign-in for ${{ name }} is in progress on ${{ computer }}. Finish it in the original window, or replace it here.`;
    case "notInstalled":
      return gt`${{ name }} is not installed on ${{ computer }} yet.`;
    case "expired":
      return gt`This sign-in expired. Try again to open a new authorization page.`;
    case "code":
      return gt`The authorization code was rejected. Try again and copy the full code from the new authorization page.`;
    case "denied":
      return gt`Authorization was declined. Try again when you are ready to grant access.`;
    case "unavailable":
      return gt`Could not start sign-in. Check the computer connection and try again.`;
    default:
      return gt`Sign-in did not finish. Try again to open a new authorization page.`;
  }
}

interface HarnessSignInProps {
  readonly api: PacApi | null;
  readonly environmentId: EnvironmentId;
  readonly computerLabel: string;
  readonly provider: ServerProvider;
  /** The panel was opened to sign in, so the sign-in starts without a second click. */
  readonly autoStart?: boolean;
  readonly focused?: boolean;
  readonly onInspect?: () => void;
}

export function HarnessSignIn(props: HarnessSignInProps) {
  return (
    <HarnessDetails
      key={JSON.stringify([props.environmentId, props.provider.instanceId])}
      {...props}
    />
  );
}

function HarnessDetails(props: HarnessSignInProps) {
  const { provider, environmentId } = props;
  const gt = useGT();
  const m = useMessages();
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const canRefresh = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);
  const config = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const envKey = environmentKeyFor(provider.driver);
  const hasKey =
    !!envKey &&
    hasEnvironmentKey(config?.settings.providerInstances[provider.instanceId], envKey.env);
  const reportedCount = provider.models.filter((model) => !model.isCustom).length;
  const inspectFailure =
    provider.installed &&
    provider.status === "error" &&
    provider.auth.status !== "unauthenticated" &&
    props.onInspect;
  const refresh = async (refreshModels = false) => {
    if (
      inspectFailure &&
      (pending ||
        readEnvironment(environmentId)?.connection.phase !== "connected" ||
        !readEnvironmentScope(environmentId, AuthOrchestrationReadScope) ||
        !readEnvironmentProviders(environmentId)?.some(
          (current) =>
            current.instanceId === provider.instanceId &&
            current.enabled &&
            current.driver === provider.driver &&
            current.installed &&
            current.status === "error",
        ))
    )
      return;
    const input = {
      instanceId: provider.instanceId,
      ...(refreshModels ? { refreshModels: true, fresh: true } : {}),
    };
    if (!refreshModels) {
      await refreshProviders({ environmentId, input });
      return;
    }
    const request = ++latest.current;
    setPending(true);
    setError(null);
    const result = await refreshProviders({ environmentId, input }).finally(() => {
      if (request === latest.current) setPending(false);
    });
    if (
      request === latest.current &&
      result._tag === "Failure" &&
      !isAtomCommandInterrupted(result)
    ) {
      const cause = squashAtomCommandFailure(result);
      setError(
        !inspectFailure && cause instanceof Error ? cause.message : gt`Could not refresh models.`,
      );
    }
  };
  if (inspectFailure) {
    const version = provider.version ?? provider.installedVersion;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <div
          role="status"
          className="min-w-32 flex-1 text-pac-sm text-muted-foreground wrap-anywhere"
        >
          {version && (
            <span>
              {gt`Version`} {version} ·{" "}
            </span>
          )}
          {pending ? gt`Checking…` : (error ?? agentCheckFailure(provider, m))}
        </div>
        {canRefresh && (
          <Button size="sm" variant="outline" disabled={pending} onClick={() => void refresh(true)}>
            {gt`Retry`}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={inspectFailure}>{gt`Connection details`}</Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      {!(hasKey && provider.installed) && (
        <HarnessAccount
          key={
            !provider.installed && !usesProviderSetupSection(provider)
              ? "terminal-install"
              : "account"
          }
          {...props}
          refresh={refresh}
        />
      )}
      {envKey && <ApiKeyForm {...props} variable={envKey} hasKey={hasKey} />}
      {provider.enabled && provider.installed && provider.auth.status !== "unauthenticated" && (
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span role="status">
            {pending
              ? gt`Loading models…`
              : reportedCount
                ? gt`${plural({ count: reportedCount }, { one: part`${{ count: reportedCount }} model loaded`, other: part`${{ count: reportedCount }} models loaded` })}`
                : gt`No models reported for this provider yet.`}
          </span>
          {canRefresh && (
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => void refresh(true)}
            >
              {gt`Refresh models`}
            </Button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function HarnessAccount(
  props: HarnessSignInProps & { readonly refresh: (models?: boolean) => Promise<void> },
) {
  const gt = useGT();
  const { environmentId, provider, refresh } = props;
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [terminal, setTerminal] = useState<string | null>(null);
  const cli = harnessCliFor(provider.driver);
  const method = signInMethod(provider);
  const scope = JSON.stringify([environmentId, provider.instanceId]);
  const name = agentName(provider);
  const session =
    terminal !== null && serverConfig
      ? {
          environmentId,
          driver: provider.driver,
          providerInstanceId: provider.instanceId,
          agent: name,
          cwd: serverConfig.cwd,
          command: terminal,
          keybindings: serverConfig.keybindings,
        }
      : null;
  const closeTerminal = () => {
    setTerminal(null);
    void refresh();
  };
  const terminalPanel =
    session &&
    (!provider.installed && session.command === cli?.install ? (
      <HarnessInstallTerminal session={session} onClose={closeTerminal} />
    ) : (
      <AgentInstallTerminal
        key={terminal}
        session={session}
        onCommandFinished={() => refresh(provider.installed)}
        onClose={closeTerminal}
      />
    ));
  const openTerminal =
    canOperateTerminal && canManage
      ? (command: string) => {
          if (
            readEnvironmentScope(environmentId, AuthTerminalOperateScope) &&
            readEnvironmentScope(environmentId, AuthProvidersManageScope) &&
            readEnvironment(environmentId)?.connection.phase === "connected"
          ) {
            appUsage(environmentId).action(
              command === cli?.install ? "agent_install_requested" : "agent_sign_in_requested",
            );
            setTerminal(command);
          }
        }
      : null;
  const instance = serverConfig?.settings.providerInstances[provider.instanceId];
  if (
    props.focused &&
    provider.installed &&
    provider.setup?.canAuthenticate &&
    usesProviderSetupSection(provider)
  ) {
    return (
      <ProviderAuthenticationSection
        environmentId={environmentId}
        environmentLabel={props.computerLabel}
        instanceId={provider.instanceId}
        provider={provider}
        readOnly={!canManage}
      />
    );
  }

  if (usesProviderSetupSection(provider)) {
    const isAntigravity = provider.driver === "antigravity";
    // Claude and Codex store `"claude"` / `"codex"` as default binaryPath, which ProviderSetupSection
    // would mistake for a custom executable override; server `canInstall` already rejects overrides.
    const binaryPath =
      isAntigravity &&
      instance?.config &&
      typeof instance.config === "object" &&
      "binaryPath" in instance.config
        ? String(instance.config.binaryPath)
        : undefined;
    const enable = () => {
      void persist({
        operation: "upsert",
        instanceId: provider.instanceId,
        instance: turnedOnInstance(instance ?? { driver: provider.driver }),
      }).then((result) => {
        if (result._tag === "Success") void refresh();
      });
    };
    return (
      <ProviderSetupSection
        environmentId={environmentId}
        environmentLabel={props.computerLabel}
        instanceId={provider.instanceId}
        displayName={name}
        provider={provider}
        {...(isAntigravity
          ? {
              binaryPath,
              authMethod: readAntigravityAuthMethod(instance?.config),
              managedRuntime: true,
            }
          : {})}
        enabled={provider.enabled}
        readOnly={!canManage}
        onEnable={enable}
      />
    );
  }

  if (!provider.installed) {
    return (
      <div className="flex flex-col gap-2">
        {!terminalPanel && (
          <Guide>
            {gt`${{ name }} is not installed on ${{ computer: props.computerLabel }} yet.`}
          </Guide>
        )}
        {!terminalPanel && cli && cli.install !== null && openTerminal ? (
          <Button
            size="sm"
            variant="outline"
            className="w-fit"
            onClick={() => openTerminal(cli.install!)}
          >
            <T>Install in a terminal</T>
          </Button>
        ) : null}
        {terminalPanel}
      </div>
    );
  }

  if (method === "app") {
    return (
      <>
        {provider.driver === "cursor" && provider.auth.status !== "authenticated" && (
          <Guide>
            {gt`Authorize Grok Build here to load models in PAC, even if the terminal CLI is already signed in.`}
          </Guide>
        )}
        <ProviderAuthenticationSection
          environmentId={environmentId}
          environmentLabel={props.computerLabel}
          instanceId={provider.instanceId}
          provider={provider}
          readOnly={!canManage}
        />
      </>
    );
  }

  if (!canManage) return <Guide>{gt`Provider setup is read-only.`}</Guide>;

  if (!cli) {
    return (
      <Guide>
        {gt`Sign in to ${{ name }} with its own command on ${{ computer: props.computerLabel }}.`}
      </Guide>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {method === "device" || method === "paste" ? (
        <CliLogin
          key={scope}
          environmentId={environmentId}
          session={harnessLoginSession(environmentId, provider.instanceId)}
          api={props.api}
          cli={cli}
          name={name}
          computerLabel={props.computerLabel}
          signedIn={provider.auth.status === "authenticated"}
          autoStart={props.autoStart === true}
          onFinished={() => refresh(true)}
          openTerminal={openTerminal}
        />
      ) : method === "terminal" ? (
        <div className="flex flex-col gap-2">
          <Guide>{terminalGuide(gt, cli, name)}</Guide>
          {openTerminal ? (
            <Button
              size="sm"
              variant="outline"
              className="w-fit"
              onClick={() => openTerminal(loginCommand(cli))}
            >
              <T>Open terminal to sign in</T>
            </Button>
          ) : (
            <Guide>
              <T>This connection cannot control terminals.</T>
            </Guide>
          )}
        </div>
      ) : null}
      {terminalPanel}
    </div>
  );
}

function HarnessInstallTerminal({
  session,
  onClose,
}: Pick<ComponentProps<typeof AgentInstallTerminal>, "session" | "onClose">) {
  const gt = useGT();
  const { environmentId, providerInstanceId: instanceId, agent: name } = session;
  const canCheck = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const verify = useCheckInstallation(environmentId, instanceId);
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<"ready" | "checking" | InstallCheck>("ready");
  const latest = useRef(0);
  const check = async () => {
    const request = ++latest.current;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) {
      setPhase("unconfirmed");
      return;
    }
    setPhase("checking");
    const outcome = await verify();
    if (request === latest.current) setPhase(outcome);
  };

  const progress = (label: string) => (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pe-3 text-xs">
      <span role="status">{label}</span>
      <ProgressBar label={label} percent={null} className="h-1" />
    </div>
  );
  const finishedStatus =
    phase === "ready" ? null : phase === "checking" ? (
      progress(gt`Checking ${{ name }}.`)
    ) : phase === "installed" ? (
      <span className="text-xs" role="status">{gt`Installed.`}</span>
    ) : (
      <div className="flex min-w-0 flex-wrap items-center gap-2 pe-2 text-xs">
        <span role="alert" className="text-pac-warn-text">
          {phase === "missing"
            ? gt`Install failed.`
            : gt`Could not check the cloud computer. Try again.`}
        </span>
        {phase === "unconfirmed" && canCheck && (
          <Button size="xs" variant="outline" onClick={() => void check()}>
            {gt`Check again`}
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            if (!readEnvironmentScope(environmentId, AuthTerminalOperateScope)) return;
            setPhase("ready");
            setAttempt((value) => value + 1);
          }}
        >
          {gt`Retry installation`}
        </Button>
      </div>
    );

  return (
    <AgentInstallTerminal
      key={attempt}
      session={session}
      runningStatus={progress(gt`Installing…`)}
      finishedStatus={finishedStatus}
      onCommandFinished={() => void check()}
      onClose={onClose}
    />
  );
}

function terminalGuide(gt: ReturnType<typeof useGT>, cli: PacHarnessCli, name: string): string {
  switch (cli.driver) {
    case "opencode":
      return gt`OpenCode signs in from a menu. In the terminal, press Enter, pick the provider whose account or API key you use, and follow its steps.`;
    case "pi":
      return gt`Pi signs in from inside Pi. In the terminal, press Enter to start Pi, type /login, pick a provider and follow its steps, then type /quit.`;
    default:
      return gt`${{ name }} signs in from a terminal. Press Enter in the terminal to run the command, then follow its steps.`;
  }
}

function Guide(props: { readonly children: ReactNode }) {
  return <p className="text-xs leading-5 text-muted-foreground">{props.children}</p>;
}

function CliLogin(props: {
  readonly environmentId: EnvironmentId;
  readonly session: HarnessLoginSession;
  readonly api: PacApi | null;
  readonly cli: PacHarnessCli;
  readonly name: string;
  readonly computerLabel: string;
  readonly signedIn: boolean;
  readonly autoStart: boolean;
  readonly onFinished: () => Promise<void>;
  readonly openTerminal: ((command: string) => void) | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { api, cli, session } = props;
  const view = useStore(session.store);
  const [error, setError] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");
  const [browserFor, setBrowserFor] = useState<string | null>(null);
  const pacBrowserAvailable = usePacBrowserSignInAvailable(props.environmentId);
  const state = view.prompt;
  const busy = ["starting", "checking", "reconnecting"].includes(view.phase);
  const start = () => {
    if (
      !readEnvironmentScope(props.environmentId, AuthProvidersManageScope) ||
      readEnvironment(props.environmentId)?.connection.phase !== "connected"
    )
      return;
    setError(null);
    setPasted("");
    setBrowserFor(null);
    appUsage(props.environmentId).action("agent_sign_in_requested");
    void session.start(
      cli.driver,
      () => pacApiFor(props.environmentId),
      props.onFinished,
      props.signedIn,
    );
  };
  const startIfAsked = useEffectEvent(() => {
    if (props.autoStart && !props.signedIn && session.store.getState().phase === "idle") start();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- start the requested sign-in once this computer connects
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- reset the local form for the requested login
    if (api) startIfAsked();
  }, [api]);

  const sendCode = async () => {
    if (
      !pasted.trim() ||
      !readEnvironmentScope(props.environmentId, AuthProvidersManageScope) ||
      readEnvironment(props.environmentId)?.connection.phase !== "connected"
    )
      return;
    setError(null);
    try {
      await session.submit(pasted.trim());
      setPasted("");
    } catch {
      setError(gt`Could not submit the code. Check the connection and try again.`);
    }
  };

  const openPage = (url: string) => {
    if (!isWebUrl(url)) return;
    void ensureLocalApi()
      .shell.openExternal(url)
      .catch(() => setError(gt`Could not open the provider link.`));
  };

  const install = view.failure === "notInstalled" ? cli.install : null;
  const terminalFallback = props.openTerminal ? (
    <button
      type="button"
      className="w-fit text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
      onClick={() => props.openTerminal?.(install ?? loginCommand(cli))}
    >
      {install ? <T>Install in a terminal</T> : <T>Use a terminal instead</T>}
    </button>
  ) : null;

  const cancelButton = (
    <Button
      size="sm"
      variant="ghost-muted"
      disabled={!api}
      onClick={() =>
        void session
          .cancel()
          .catch(() => setError(gt`Could not cancel sign-in. Check the connection and try again.`))
      }
    >
      <T>Cancel</T>
    </Button>
  );
  if (!state?.url || view.phase !== "authorize") {
    const unconfirmed = view.phase === "unconfirmed" && !props.signedIn;
    return (
      <div className="flex flex-col gap-2">
        {view.phase === "failed" ? (
          <p role="alert" className="text-xs text-destructive">
            {failureHint(view.failure, gt, cli.name, props.computerLabel)}
          </p>
        ) : (
          <Guide>
            {busy
              ? progressLabel(view.phase, gt)
              : unconfirmed
                ? gt`Authorization finished. Check the sign-in status on this computer again.`
                : props.signedIn
                  ? gt`${{ name: props.name }} is signed in on ${{ computer: props.computerLabel }}.`
                  : cli.login.kind === "device"
                    ? gt`${{ name: props.name }} signs in with a one-time code: you open a link in any browser, enter the code, and ${{ computer: props.computerLabel }} finishes by itself.`
                    : gt`${{ name: props.name }} signs in through your browser: you open a link, sign in, and paste the code the page shows back here.`}
          </Guide>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {busy ? (
            session.canCancel ? (
              cancelButton
            ) : null
          ) : (
            <Button
              size="sm"
              variant="outline"
              disabled={api === null}
              onClick={() => (unconfirmed ? void session.check(props.onFinished) : start())}
            >
              {unconfirmed
                ? gt`Check again`
                : props.signedIn && view.phase !== "failed"
                  ? gt`Sign in again`
                  : view.failure === "inProgress"
                    ? gt`Replace sign-in`
                    : view.phase === "failed"
                      ? gt`Try again`
                      : gt`Sign in to ${{ name: props.name }}`}
            </Button>
          )}
          {unconfirmed && (
            <Button size="sm" variant="ghost-muted" disabled={!api} onClick={start}>
              {gt`Sign in again`}
            </Button>
          )}
          {!busy && terminalFallback}
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
    );
  }

  const url = state.url;
  return (
    <>
      <div className="flex flex-col gap-3 rounded-lg border border-foreground/10 p-3 text-sm">
        <Step n={1}>
          <span>
            {cli.login.kind === "device" ? (
              <T>Open the sign-in page in any browser and sign in.</T>
            ) : (
              <T>Open the sign-in page and sign in.</T>
            )}
          </span>
          <span className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" variant="outline" onClick={() => openPage(url)}>
              {messages(providerLocalBrowserLabel)}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={!pacBrowserAvailable}
              onClick={() => {
                if (isWebUrl(url)) setBrowserFor(state.id);
              }}
            >
              {messages(pacBrowserLabel)}
            </Button>
          </span>
          <code className="select-all font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">
            {url}
          </code>
        </Step>
        {cli.login.kind === "device" ? (
          <Step n={2}>
            {state.code ? (
              <>
                <span>
                  <T>Enter this code on the page:</T>
                </span>
                <span className="flex items-center gap-1.5">
                  <code className="rounded bg-muted px-2 py-1 font-mono text-base tracking-widest select-all text-foreground">
                    {state.code}
                  </code>
                  <CopyButton value={state.code} label={gt`Copy code`} />
                </span>
              </>
            ) : (
              <span>
                <T>Approve the sign-in on the page.</T>
              </span>
            )}
            <Guide>
              <T>
                Waiting for you to finish in the browser… <Var>{props.computerLabel}</Var> continues
                by itself.
              </T>
            </Guide>
          </Step>
        ) : (
          <Step n={2}>
            <span>
              <T>Paste the code the page shows after you sign in:</T>
            </span>
            <form
              className="flex flex-wrap items-center gap-1.5"
              onSubmit={(event) => {
                event.preventDefault();
                void sendCode();
              }}
            >
              <Input
                size="sm"
                className="w-72"
                autoComplete="off"
                value={pasted}
                maxLength={4_096}
                aria-label={gt`Code from the sign-in page`}
                onChange={(event) => setPasted(event.target.value)}
              />
              <Button size="sm" variant="outline" type="submit" disabled={!pasted.trim()}>
                <T>Continue</T>
              </Button>
            </form>
          </Step>
        )}
        <div className="flex flex-wrap items-center gap-3">
          {cancelButton}
          {terminalFallback}
        </div>
        {error ? <p className="text-xs text-destructive">{error}</p> : null}
      </div>
      {browserFor === state.id ? (
        <SignInBrowserPanel
          environmentId={props.environmentId}
          url={url}
          open
          onOpenChange={(open) => {
            if (!open) setBrowserFor(null);
          }}
        />
      ) : null}
    </>
  );
}

function Step(props: { readonly n: number; readonly children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-foreground/10 text-2xs font-medium">
        {props.n}
      </span>
      <div className="flex min-w-0 flex-col gap-1.5">{props.children}</div>
    </div>
  );
}

function CopyButton(props: { readonly value: string; readonly label: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  const label = isCopied ? gt`Copied` : props.label;
  return (
    <Button
      size="icon-sm"
      variant="ghost-muted"
      aria-label={label}
      title={label}
      onClick={() => copyToClipboard(props.value)}
    >
      <PacMorphIcon name={isCopied ? "check" : "copy"} />
    </Button>
  );
}

// Stay mounted when the settings push changes the sign-in controls during a key update.
function ApiKeyForm(
  props: HarnessSignInProps & {
    readonly variable: PacCliEnvKey;
    readonly hasKey: boolean;
  },
) {
  const gt = useGT();
  const m = useMessages();
  const { provider, environmentId, variable, hasKey } = props;
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const locks = managedInstanceLocks(useManagedPolicy(environmentId), provider.driver);
  const editable =
    canManage && !locks?.wholeEnvironment && !locks?.environmentNames.has(variable.env);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const refresh = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
    reportDefect: false,
  });
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [retry, setRetry] = useState<"save" | "remove" | null>(null);
  const pending = useRef(false);
  const { instanceId } = provider;

  const updateKey = async (action: "save" | "remove", checkOnly: boolean) => {
    const inWorkspace = captureThreadWorkspace();
    const removed = action === "remove";
    let saved = checkOnly;
    const unconfirmed = removed
      ? gt`Key removed. Check the directory sign-in before continuing.`
      : gt`Key saved. Sign-in has not been verified yet.`;
    try {
      if (!checkOnly) {
        const decision = await prepareCredentialChange(
          environmentId,
          props.computerLabel,
          provider,
          action,
          m,
        );
        if (!decision.allowed) {
          if (decision.reason) setError(decision.reason);
          return;
        }
        setMessage("");
        setRetry(null);
        const result = await persist({
          operation: "upsert",
          instanceId,
          instance: removed
            ? withoutEnvironmentKey(decision.instance, variable.env)
            : withEnvironmentKey(decision.instance, variable.env, value),
        });
        if (result._tag !== "Success") {
          setError(
            removed
              ? gt`Could not remove the key.`
              : gt`Could not save the key. Check the connection and try again.`,
          );
          return;
        }
        saved = true;
        setValue("");
        setOpen(false);
      }
      setMessage(unconfirmed);
      setRetry(action);
      if (
        !inWorkspace({ environmentId }) ||
        readEnvironment(environmentId)?.connection.phase !== "connected" ||
        !readEnvironmentScope(environmentId, AuthOrchestrationReadScope)
      )
        return;
      const result = await refresh({
        environmentId,
        input: { instanceId, fresh: true, refreshModels: true },
      });
      if (
        result._tag !== "Success" ||
        !inWorkspace({ environmentId }) ||
        readEnvironment(environmentId)?.connection.phase !== "connected"
      )
        return;
      // ACO can omit the provider list from the response when it is already streamed.
      const current =
        result.value?.providers?.find((item) => item.instanceId === instanceId) ??
        readEnvironmentProviders(environmentId)?.find((item) => item.instanceId === instanceId);
      if (
        !current ||
        current.driver !== provider.driver ||
        !current.enabled ||
        current.checkedAt === provider.checkedAt ||
        !current.installed ||
        current.modelsRetained ||
        current.auth.status === "unknown"
      )
        return;
      if (current.auth.status === "unauthenticated") {
        if (removed) setMessage(gt`Key removed. Sign in to continue.`);
        else {
          setMessage("");
          setError(gt`Key saved, but authentication failed. Check the key or replace it.`);
        }
        return;
      }
      if (current.status !== "ready") return;
      const api = current.auth.type === "apiKey" || current.auth.type === "api-key";
      if (!removed && !api) return;
      const identity = agentIdentity(current);
      setMessage(
        removed
          ? api
            ? gt`Key removed. The directory still uses an API key.`
            : identity
              ? gt`Key removed. Now signed in as ${{ identity }}.`
              : gt`Key removed. A sign-in is available. Check the account before continuing.`
          : gt`Key saved. The Agent reports an API key. Check pricing and limits with the provider.`,
      );
      setRetry(null);
    } catch {
      // An RPC failure can contain the submitted payload. Never display it.
      if (!saved)
        setError(
          removed
            ? gt`Could not remove the key.`
            : gt`Could not save the key. Check the connection and try again.`,
        );
    }
  };

  const change = async (action: "save" | "remove", checkOnly = false) => {
    if (pending.current || !editable || (!checkOnly && action === "save" && !value.trim())) return;
    pending.current = true;
    setBusy(true);
    setError("");
    await updateKey(action, checkOnly).finally(() => {
      pending.current = false;
      setBusy(false);
    });
  };

  if (!provider.installed || (!editable && !hasKey)) return null;
  return (
    <div className="flex flex-col items-start gap-2">
      {hasKey && (
        <Guide>
          {gt`${{ name: agentName(provider) }} uses its own API key. It does not use an account signed in on this computer.`}
        </Guide>
      )}
      {editable &&
        (open ? (
          <form
            className="flex w-full flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void change("save");
            }}
          >
            <label className="flex flex-col gap-1 text-xs text-muted-foreground">
              {variable.label}
              <Input
                size="sm"
                type="password"
                className="w-72 max-w-full"
                autoComplete="off"
                maxLength={4_096}
                value={value}
                disabled={busy}
                onChange={(event) => setValue(event.target.value)}
              />
            </label>
            <Guide>{gt`Kept on the computer as a hidden ${{ variable: variable.env }} for this Agent.`}</Guide>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" variant="outline" disabled={busy || !value.trim()}>
                <T>Save key</T>
              </Button>
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={busy}
                type="button"
                onClick={() => {
                  setValue("");
                  setError("");
                  setOpen(false);
                }}
              >
                <T>Cancel</T>
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" disabled={busy} onClick={() => setOpen(true)}>
              {hasKey ? gt`Replace key` : gt`Use an API key instead`}
            </Button>
            {hasKey && (
              <Button
                size="sm"
                variant="ghost-muted"
                disabled={busy}
                onClick={() => void change("remove")}
              >
                <T>Remove key</T>
              </Button>
            )}
          </div>
        ))}
      {message && (
        <p role="status" className="text-xs text-muted-foreground">
          {message}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {retry && !busy && editable && (
        <Button size="sm" variant="outline" onClick={() => void change(retry, true)}>
          <T>Check again</T>
        </Button>
      )}
    </div>
  );
}
