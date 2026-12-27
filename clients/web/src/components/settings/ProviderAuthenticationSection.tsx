import { appUsage } from "~/pac/analytics"; // PAC: record the request only.
import { isPacProduct } from "~/pac/product"; // PAC: name the sign-in method before starting a flow.
import { prepareCredentialChange, type CredentialAction } from "~/pac/harness/credentialChange"; // PAC: confirm the affected connections.
import { agentSignInMethods } from "~/pac/harness/agentAccess.logic";
import { PreferredSignInMethod } from "~/pac/harness/preferredSignInMethod";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  ProviderAuthInteraction,
  ProviderAuthRespondInput,
  ProviderAuthResponse,
  ProviderInstanceId,
  ServerProvider,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { lazy, Suspense, use, useRef, useState } from "react";
import { pacBrowserLabel, providerLocalBrowserLabel } from "../../pac/workspace/panelSurfaces";
import {
  SignInBrowserPanel,
  usePacBrowserSignInAvailable,
} from "../../pac/harness/SignInBrowserPanel";
import { CopyIcon } from "lucide-react";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { isWebUrl } from "../../browser/webUrl";
import { ensureLocalApi } from "../../localApi";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { readProviderAuthCallbackMode } from "./providerSignInRouting";

const ProviderAuthTerminal = lazy(() => import("./ProviderAuthTerminal"));

export function ProviderAuthenticationSection({
  environmentId,
  environmentLabel,
  instanceId,
  provider,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly instanceId: ProviderInstanceId;
  readonly provider: ServerProvider;
  readonly readOnly: boolean;
}) {
  const m = useMessages();
  const gt = useGT();
  const messages = useMessages();
  const target = { environmentId, input: { instanceId } };
  const query = useEnvironmentQuery(serverEnvironment.providerAuthState(target), messages);
  const commands = { reportFailure: false, reportDefect: false };
  const start = useAtomCommand(serverEnvironment.startProviderAuth, commands);
  const respond = useAtomCommand(serverEnvironment.respondProviderAuth, commands);
  const complete = useAtomCommand(serverEnvironment.completeProviderAuth, commands);
  const cancel = useAtomCommand(serverEnvironment.cancelProviderAuth, commands);
  const logout = useAtomCommand(serverEnvironment.logoutProviderAuth, commands);
  const [methodId, setMethodId] = useState("");
  const [draft, setDraft] = useState({ id: "", values: {} as Record<string, string> });
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const pendingRef = useRef(false);
  const terminalQueue = useRef<ProviderAuthRespondInput[]>([]);
  const terminalSending = useRef(false);
  const auth = query.data;
  const pac = isPacProduct();
  const picked = use(PreferredSignInMethod); // PAC: chosen in AgentSetupDialog
  const signIn = pac ? agentSignInMethods(provider.driver, auth?.methods, messages, picked) : null;
  const methods = signIn?.choices ?? auth?.methods;
  // PAC: show the stored method when returning to an existing key, but never
  // preselect a paid method on a new connection.
  const currentCodexKey =
    pac &&
    provider.driver === "codex" &&
    (provider.auth.type === "apiKey" || provider.auth.type === "api-key");
  const savedKeyMethod =
    currentCodexKey && provider.auth.status === "authenticated"
      ? methods?.find(({ id }) => id === "apiKey" || id === "api-key")
      : undefined;
  const selectedMethod = methods?.find(
    (method) => method.id === (methodId || savedKeyMethod?.id || signIn?.initialId),
  );
  // PAC: Codex stores the key in the active login directory.
  const codexKey =
    pac &&
    provider.driver === "codex" &&
    (selectedMethod?.id === "apiKey" || selectedMethod?.id === "api-key");
  const interaction = auth?.interaction;
  const active =
    auth?.phase === "starting" || auth?.phase === "waiting" || auth?.phase === "verifying";
  const signedIn =
    provider.auth.status === "authenticated" ||
    (provider.auth.status === "unknown" && auth?.phase === "succeeded");
  const isDiscovering =
    provider.driver === "acpRegistry" &&
    !active &&
    !signedIn &&
    !query.error &&
    auth?.methods === undefined;
  const needsExternalSetup =
    !active &&
    !signedIn &&
    (provider.setup?.canAuthenticate === false ||
      (provider.driver === "acpRegistry" && auth?.methods?.length === 0));
  const usesCredentials =
    provider.driver === "antigravity" &&
    (provider.auth.type === "gemini-api-key" || provider.auth.type === "agent-platform");
  const accountDescription = active
    ? auth?.phase === "starting"
      ? (auth.message ?? (usesCredentials ? gt`Connecting…` : gt`Starting sign-in…`))
      : ((interaction ? null : auth?.message) ??
        (auth?.phase === "verifying"
          ? usesCredentials
            ? gt`Checking credentials and loading models…`
            : gt`Checking your account…`
          : interaction?.type === "terminal"
            ? gt`Complete sign-in in the terminal below.`
            : interaction?.type === "credentials"
              ? gt`Enter your credentials below.`
              : gt`Finish signing in in your browser.`))
    : signedIn
      ? currentCodexKey
        ? gt`Key saved. The Agent reports an API key. Check pricing and limits with the provider.`
        : gt`Signed in.`
      : isDiscovering
        ? gt`Discovering sign-in methods…`
        : needsExternalSetup
          ? gt`No in-app sign-in advertised. Follow the provider's docs to finish setup.`
          : usesCredentials
            ? gt`Connect on ${{ environment: environmentLabel }} to load models.`
            : gt`Sign in on ${{ environment: environmentLabel }}.`;
  const statusMessage =
    auth?.phase === "failed"
      ? auth.message
      : pac && auth?.phase === "cancelled"
        ? signedIn
          ? gt`The request was cancelled.`
          : gt`Sign-in cancelled.`
        : null;
  const disabled = readOnly || pending || query.error !== null || isDiscovering;
  const draftId = `${auth?.flowId ?? ""}:${interaction?.id ?? ""}`;
  const values = draft.id === draftId ? draft.values : {};
  const url =
    interaction?.type === "browser" || interaction?.type === "deviceCode"
      ? interaction.url
      : auth?.authorizationUrl;
  // PAC: offer just the two browsers for the sign-in page, the local one or the Pac browser.
  const pacBrowserAvailable = usePacBrowserSignInAvailable(environmentId);
  const [browserFlowId, setBrowserFlowId] = useState<string | null>(null);
  const browserPanelOpen = auth?.flowId != null && browserFlowId === auth.flowId && Boolean(url);

  async function run(
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    action: CredentialAction = "continue",
  ) {
    if (readOnly || pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    setError(null);
    return runCredentialCommand(command, action).finally(() => {
      pendingRef.current = false;
      setPending(false);
    });
  }

  async function runCredentialCommand(
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
    action: CredentialAction,
  ) {
    let succeeded = false;
    try {
      // PAC: a login can serve more than one connection. Verify the target again on submit.
      if (pac) {
        const decision = await prepareCredentialChange(
          environmentId,
          environmentLabel,
          provider,
          action,
          m,
        );
        if (!decision.allowed) {
          setError(decision.reason);
          return false;
        }
      }
      // PAC: a sign-in starts once, regardless of how many follow-up prompts it needs.
      if (pac && (action === "start" || action === "start-key"))
        appUsage(environmentId).action("agent_sign_in_requested");
      const result = await command();
      if (result._tag === "Success") succeeded = true;
      else if (!isAtomCommandInterrupted(result)) {
        const failure = squashAtomCommandFailure(result);
        setError(
          action !== "credentials" && failure instanceof Error
            ? (thrownErrorMessage(failure, m) ?? failure.message)
            : gt`Provider sign-in failed. Try again.`,
        );
      }
    } catch {
      setError(gt`Provider sign-in failed. Try again.`);
    }
    return succeeded;
  }

  async function send(response: ProviderAuthResponse) {
    if (!auth?.flowId || !interaction) return false;
    // PAC: reject invalid drafts before showing the replacement confirmation.
    if (pac && provider.driver === "codex" && response.type === "credentials") {
      const key = response.values.apiKey?.trim();
      if (!key || key.length > 4096 || /\s/u.test(key)) {
        setError(gt`Enter an OpenAI API key.`);
        return false;
      }
    }
    return run(
      () =>
        respond({
          environmentId,
          input: { instanceId, flowId: auth.flowId!, interactionId: interaction.id, response },
        }),
      response.type === "credentials" ? "credentials" : "continue",
    );
  }

  async function openBrowser() {
    if (!url || readOnly) return;
    if (!isWebUrl(url)) {
      setError(gt`This sign-in link is not a web address, so it was not opened.`);
      return;
    }
    const requiresConsent = interaction?.type === "browser" && interaction.requiresConsent;
    // Reserve tabs before awaiting consent; browsers block later opens.
    const pending = requiresConsent && !window.desktopBridge ? window.open("", "_blank") : null;
    if (pending) pending.opener = null;
    try {
      if (requiresConsent && !(await send({ type: "browser", action: "accept" }))) {
        pending?.close();
        return;
      }
      if (pending) pending.location.href = url;
      else await ensureLocalApi().shell.openExternal(url);
      setError(null);
    } catch {
      pending?.close();
      setError(
        pac
          ? gt`Could not open the provider link.`
          : gt`Could not open the sign-in page. Copy the link and open it in your browser.`,
      );
    }
  }

  async function openInPacBrowser() {
    if (!url || readOnly || !auth?.flowId) return;
    if (!isWebUrl(url)) {
      setError(gt`This sign-in link is not a web address, so it was not opened.`);
      return;
    }
    const flowId = auth.flowId;
    if (
      interaction?.type === "browser" &&
      interaction.requiresConsent &&
      !(await send({ type: "browser", action: "accept" }))
    )
      return;
    setError(null);
    setBrowserFlowId(flowId);
  }

  function updateDraft(name: string, value: string) {
    setDraft({ id: draftId, values: { ...values, [name]: value } });
  }

  return (
    <SettingsRow
      title={gt`Account`}
      description={
        signedIn && !active && provider.auth.email?.trim() ? (
          <span>
            <T>
              Signed in as{" "}
              <RedactedSensitiveText
                key={provider.auth.email}
                value={provider.auth.email}
                ariaLabel={gt`Toggle account email visibility`}
                revealTooltip={gt`Click to reveal email`}
                hideTooltip={gt`Click to hide email`}
                className="max-w-full truncate"
              />
            </T>
          </span>
        ) : (
          <span role="status">{accountDescription}</span>
        )
      }
      status={
        statusMessage ? (
          <p role="status" className="[overflow-wrap:anywhere]">
            {statusMessage}
          </p>
        ) : undefined
      }
      control={
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          {!active && (auth?.methods?.length ?? 0) > 1 ? (
            <Select
              value={selectedMethod?.id ?? ""}
              disabled={disabled}
              onValueChange={(value) => setMethodId(value ?? "")}
            >
              <SelectTrigger size="sm" aria-label={gt`Sign-in method`} className="w-auto min-w-44!">
                <SelectValue>{selectedMethod?.name ?? gt`Provider default`}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {!signIn?.initialId && (
                  <SelectItem value="">
                    <T>Provider default</T>
                  </SelectItem>
                )}
                {methods?.map((method) => (
                  <SelectItem key={method.id} value={method.id}>
                    {method.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {url ? (
            <>
              <Button
                size="sm"
                variant="outline"
                disabled={disabled}
                onClick={() => void openBrowser()}
              >
                {pac ? messages(providerLocalBrowserLabel) : <T>Open browser</T>}
              </Button>
              {pac ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={disabled || !pacBrowserAvailable}
                  onClick={() => void openInPacBrowser()}
                >
                  {messages(pacBrowserLabel)}
                </Button>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <Button
                      aria-label={gt`Copy sign-in link`}
                      size="icon-sm"
                      variant="ghost-muted"
                      disabled={disabled}
                      onClick={() => {
                        // Copy during the click to retain clipboard activation; consent must still be
                        // recorded before use.
                        const copied = writeTextToClipboard(url, {
                          target: "Provider sign-in link",
                          unavailableMessage: msg(
                            "Clipboard API is unavailable while copying Provider sign-in link.",
                          ),
                          failureMessage: msg(
                            "Failed to copy Provider sign-in link to the clipboard.",
                          ),
                        });
                        void (async () => {
                          await copied;
                          if (interaction?.type === "browser" && interaction.requiresConsent)
                            await send({ type: "browser", action: "accept" });
                        })().catch(() => setError(gt`Could not copy the sign-in link.`));
                      }}
                    >
                      <CopyIcon />
                    </Button>
                  }
                  label={
                    <>
                      <T>Copy sign-in link</T>
                    </>
                  }
                />
              )}
            </>
          ) : null}
          <>
            {needsExternalSetup && provider.setup?.documentationUrl ? (
              <Button
                size="sm"
                variant="outline"
                render={
                  <a href={provider.setup.documentationUrl} target="_blank" rel="noreferrer" />
                }
              >
                <T>Open docs</T>
              </Button>
            ) : active && auth?.flowId ? (
              <Button
                size="sm"
                variant="ghost-muted"
                aria-label={gt`Cancel sign-in`}
                disabled={disabled}
                onClick={() =>
                  void run(
                    () => cancel({ environmentId, input: { instanceId, flowId: auth.flowId! } }),
                    "cancel",
                  )
                }
              >
                <T>Cancel</T>
              </Button>
            ) : !active && !needsExternalSetup && provider.setup?.canAuthenticate !== false ? (
              <Button
                size="sm"
                variant="outline"
                disabled={disabled || !provider.enabled || !provider.installed || !auth}
                onClick={() =>
                  void run(
                    () =>
                      start({
                        environmentId,
                        input: {
                          instanceId,
                          callbackMode: readProviderAuthCallbackMode(environmentId),
                          ...(selectedMethod ? { methodId: selectedMethod.id } : {}),
                        },
                      }),
                    codexKey ? "start-key" : "start",
                  )
                }
              >
                {codexKey
                  ? currentCodexKey
                    ? gt`Replace key`
                    : gt`Use an API key`
                  : signedIn
                    ? gt`Change account`
                    : auth?.phase === "failed" || auth?.phase === "cancelled"
                      ? usesCredentials
                        ? gt`Retry connection`
                        : gt`Retry sign-in`
                      : usesCredentials
                        ? gt`Connect`
                        : gt`Sign in`}
              </Button>
            ) : null}
            {!active && signedIn && (provider.auth.canLogout ?? provider.setup?.canAuthenticate) ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={disabled || !auth}
                onClick={() => {
                  if (pac) return void run(() => logout(target), "logout");
                  void ensureLocalApi()
                    .dialogs.confirm(
                      gt`Sign out of ${{ provider: provider.displayName ?? provider.driver }} on ${{ environment: environmentLabel }}? This stops running threads that share this sign-in. Thread history is kept.`,
                    )
                    .then((confirmed) => {
                      if (confirmed) void run(() => logout(target));
                    });
                }}
              >
                {currentCodexKey ? gt`Remove key` : gt`Sign out`}
              </Button>
            ) : null}
          </>
        </div>
      }
    >
      {interaction?.type === "terminal" ||
      interaction?.type === "credentials" ||
      interaction?.type === "deviceCode" ||
      (url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction)) ||
      error ||
      query.error ? (
        <>
          {interaction?.type === "deviceCode" ? (
            <p className="py-2 text-sm text-muted-foreground">
              <T>
                Enter code{" "}
                <code className="select-all font-mono text-foreground">
                  <Var>{interaction.userCode}</Var>
                </code>{" "}
                in your browser.
              </T>
            </p>
          ) : null}
          {interaction?.type === "terminal" ? (
            <div className="py-2">
              <Suspense
                fallback={
                  <p className="text-xs text-muted-foreground">
                    <T>Loading sign-in terminal…</T>
                  </p>
                }
              >
                <ProviderAuthTerminal
                  key={`${auth?.flowId}:${interaction.id}`}
                  output={interaction.output}
                  outputOffset={interaction.outputOffset}
                  onResponse={(response) => {
                    if (readOnly || !auth?.flowId) return;
                    for (
                      let offset = 0;
                      offset < Math.max(1, response.data.length);
                      offset += 4_096
                    ) {
                      terminalQueue.current.push({
                        instanceId,
                        flowId: auth.flowId,
                        interactionId: interaction.id,
                        response: {
                          ...response,
                          data: response.data.slice(offset, offset + 4_096),
                        },
                      });
                    }
                    if (terminalSending.current) return;
                    terminalSending.current = true;
                    void (async () => {
                      while (terminalQueue.current.length > 0) {
                        const input = terminalQueue.current.shift()!;
                        const result = await respond({ environmentId, input });
                        if (result._tag !== "Success") {
                          terminalQueue.current = [];
                          if (!isAtomCommandInterrupted(result))
                            setError(gt`The provider sign-in terminal is no longer available.`);
                          break;
                        }
                      }
                    })()
                      .catch(() => {
                        terminalQueue.current = [];
                        setError(gt`Could not send input to the provider sign-in terminal.`);
                      })
                      .finally(() => {
                        terminalSending.current = false;
                      });
                  }}
                />
              </Suspense>
            </div>
          ) : null}
          {interaction?.type === "credentials" ? (
            <ProviderAuthCredentialsForm
              key={draftId}
              fields={interaction.fields}
              disabled={disabled}
              {...(pac && provider.driver === "codex"
                ? {
                    submitLabel: gt`Save key`,
                    requiredField: { name: "apiKey", label: gt`OpenAI API key` },
                  }
                : {})}
              onSubmit={(credentials) => send({ type: "credentials", values: credentials })}
            />
          ) : null}
          {url && provider.driver === "antigravity" && isWebUrl(url) ? (
            <p className="grid gap-1 pt-2 text-sm leading-normal">
              <T>Sign-in link</T>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="truncate font-mono text-xs text-muted-foreground underline"
              >
                {url}
              </a>
            </p>
          ) : null}
          {url && (interaction?.type === "browser" ? interaction.acceptsCallback : !interaction) ? (
            <form
              className="grid gap-2 py-2 text-sm leading-normal"
              onSubmit={(event) => {
                event.preventDefault();
                if (!auth?.flowId || !values.callback?.trim()) return;
                void run(() =>
                  complete({
                    environmentId,
                    input: { instanceId, flowId: auth.flowId!, callbackUrl: values.callback! },
                  }),
                ).then((sent) => {
                  if (sent) setDraft({ id: "", values: {} });
                });
              }}
            >
              <label className="grid gap-1">
                {/* Claude Code's remote sign-in ends on claude.ai's code page, not a localhost URL. */}
                {provider.driver === "claudeAgent" ? (
                  gt`Paste the code`
                ) : (
                  <T>If the final localhost page does not load, paste its full URL here.</T>
                )}
                <Input
                  size="sm"
                  id={`provider-callback-${instanceId}`}
                  type={provider.driver === "claudeAgent" ? "password" : "url"}
                  autoComplete="off"
                  value={values.callback ?? ""}
                  disabled={disabled}
                  maxLength={16_384}
                  onChange={(event) => updateDraft("callback", event.target.value)}
                />
              </label>
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="w-fit"
                disabled={disabled || !values.callback?.trim()}
              >
                <T>Continue</T>
              </Button>
            </form>
          ) : null}
          {url && auth?.flowId ? (
            <SignInBrowserPanel
              environmentId={environmentId}
              url={url}
              open={browserPanelOpen}
              onOpenChange={(open) => setBrowserFlowId(open ? (auth?.flowId ?? null) : null)}
            />
          ) : null}
          {error || query.error ? (
            <p role="alert" className="py-2 text-xs text-destructive">
              {error ?? query.error}
            </p>
          ) : null}
        </>
      ) : null}
    </SettingsRow>
  );
}

type CredentialsInteraction = Extract<ProviderAuthInteraction, { type: "credentials" }>;

/**
 * The fields a provider asks for to sign in, such as an API key. Mount it with a key per
 * interaction so a new request starts empty. `onSubmit` resolves true once the provider took
 * the values, which clears the form.
 */
export function ProviderAuthCredentialsForm({
  fields,
  disabled,
  submitLabel,
  requiredField,
  onSubmit,
}: {
  readonly fields: CredentialsInteraction["fields"];
  readonly disabled: boolean;
  // Defaults to Connect.
  readonly submitLabel?: string;
  // PAC: an empty Codex key must never reach a replacement confirmation.
  readonly requiredField?: { readonly name: string; readonly label: string };
  readonly onSubmit: (values: Record<string, string>) => Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, string>>({});
  const cannotSubmit = disabled || (!!requiredField && !values[requiredField.name]?.trim());
  return (
    <form
      className="grid gap-2 py-2 text-sm leading-normal"
      onSubmit={(event) => {
        event.preventDefault();
        if (cannotSubmit) return;
        void onSubmit(values).then((sent) => {
          if (sent) setValues({});
        });
      }}
    >
      {fields.map((field) => (
        <label key={field.name} className="grid gap-1">
          {requiredField?.name === field.name ? requiredField.label : field.label}
          <Input
            size="sm"
            type={field.secret ? "password" : "text"}
            autoComplete="off"
            value={values[field.name] ?? ""}
            disabled={disabled}
            maxLength={16_384}
            onChange={(event) => setValues({ ...values, [field.name]: event.target.value })}
          />
        </label>
      ))}
      <Button type="submit" size="sm" variant="outline" className="w-fit" disabled={cannotSubmit}>
        {submitLabel ?? <T>Connect</T>}
      </Button>
    </form>
  );
}
