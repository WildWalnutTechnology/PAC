import { appUsage } from "../analytics";
import {
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceEnvironmentVariable,
  type ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { T, useGT } from "gt-react";
import { ChevronDownIcon } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";
import type { ProviderIdentityDraft } from "~/components/settings/AddProviderInstanceDialog.logic";
import { ProviderAccentColorPicker } from "~/components/settings/ProviderAccentColorPicker";
import { ProviderSettingsForm } from "~/components/settings/ProviderSettingsForm";
import { ProviderWizardAuthenticationStep } from "~/components/settings/ProviderWizardAuthenticationStep";
import { Dialog } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { WizardFooter, WizardHeader, WizardPanel, WizardPopup } from "~/components/ui/wizard";
import { managedInstanceLocks, useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentProviders } from "~/state/environments";
import { environmentKeyFor, withEnvironmentKey } from "../harness/harnessSignIn.logic";
import { PreferredSignInMethod } from "../harness/preferredSignInMethod";
import { cn, randomUUID } from "~/lib/utils";
import { separateSignInConfig, signInStore } from "./agentAccounts.logic";
import { moveGroupFocus, PillButton } from "./ui";

interface AgentSetupProps {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly definition: ProviderClientDefinition;
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly accentColor: string;
  readonly instanceId: string;
  readonly error: string | null;
  readonly configuredId: ProviderInstanceId | null;
  readonly config: Record<string, unknown>;
  readonly hasFields: boolean;
  readonly saving: boolean;
  readonly onIdentity: (draft: Partial<ProviderIdentityDraft>) => void;
  readonly onConfig: (value: Record<string, unknown> | undefined) => void;
  readonly onClose: () => void;
  readonly instances: ServerSettings["providerInstances"];
  /** Opens the ChatGPT token-sharing setup; absent where it is not allowed. */
  readonly onManagedCodex: (() => void) | undefined;
  /** The API key, and the directory that keeps this account's sign-in apart from the others. */
  readonly onSave: (input: {
    readonly pacEnvironment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined;
    readonly pacConfig: Readonly<Record<string, unknown>> | undefined;
  }) => void;
}

type SignInChoice = "account" | "console" | "managed" | "key";

interface SignInOption {
  readonly value: SignInChoice;
  readonly title: string;
  readonly description: string;
  /** The server's sign-in method to start on in the next step. */
  readonly method?: string;
}

/** The ways this Agent can sign in, with what each one bills to. Empty when its CLI asks itself. */
function signInOptions(
  gt: ReturnType<typeof useGT>,
  driver: ProviderDriverKind,
  name: string,
  offers: { readonly key: boolean; readonly managed: boolean },
): SignInOption[] {
  const key: SignInOption[] = offers.key
    ? [
        {
          value: "key",
          title: gt`API key`,
          description:
            driver === "claudeAgent" || driver === "antigravity"
              ? gt`Billed per use to the account that owns the key.`
              : gt`Uses the account that owns the key.`,
        },
      ]
    : [];
  switch (driver) {
    case "claudeAgent":
      return [
        {
          value: "account",
          method: "claudeai",
          title: gt`Claude subscription`,
          description: gt`Uses the quota of a Pro, Max, Team or Enterprise plan.`,
        },
        {
          value: "console",
          method: "console",
          title: gt`Anthropic Console account`,
          description: gt`Sign in with an account, billed per API use. No key to copy.`,
        },
        ...key,
      ];
    case "codex":
      return [
        {
          value: "account",
          method: "chatgpt",
          title: gt`ChatGPT subscription`,
          description: gt`Uses the quota of a ChatGPT plan. PAC can show its limits.`,
        },
        ...(offers.managed
          ? [
              {
                value: "managed" as const,
                title: gt`ChatGPT connection`,
                description: gt`Uses the same plan through ChatGPT token sharing. PAC cannot show its limits.`,
              },
            ]
          : []),
        {
          value: "key",
          method: "apiKey",
          title: gt`OpenAI API key`,
          description: gt`Billed per use. Enter the key in the next step.`,
        },
      ];
    case "antigravity":
      return [
        {
          value: "account",
          title: gt`Google account`,
          description: gt`Uses the plan of the Google account.`,
        },
        ...key,
      ];
    default:
      return key.length
        ? [
            {
              value: "account",
              title: gt`${{ name }} account`,
              description: gt`Uses the plan of the account you sign in with.`,
            },
            ...key,
          ]
        : [];
  }
}

/** How the account signs in, and a name. The full driver form stays available. */
export function AgentSetupDialog(props: AgentSetupProps) {
  const gt = useGT();
  const { driver, config, instances } = props;
  const [advanced, setAdvanced] = useState(false);
  const locks = managedInstanceLocks(useManagedPolicy(props.environmentId), driver);
  const providers = useEnvironmentProviders().get(props.environmentId) ?? [];
  const envKey = environmentKeyFor(driver);
  const canSetVariable =
    envKey !== null && !locks?.wholeEnvironment && !locks?.environmentNames.has(envKey.env);
  // Antigravity keeps its method and key in its configuration instead of a variable.
  const inConfig = driver === "antigravity";
  const canSetConfig =
    inConfig && !locks?.configKeys.has("authMethod") && !locks?.configKeys.has("apiKey");
  const created = providers.find((entry) => entry.instanceId === props.configuredId);
  const name = props.configuredId
    ? created?.displayName || props.label.trim() || props.definition.label
    : props.definition.label;
  const options = signInOptions(gt, driver, name, {
    key: canSetVariable || canSetConfig,
    managed: props.onManagedCodex !== undefined,
  });
  const [picked, setPicked] = useState<SignInChoice>("account");
  const [apiKey, setApiKey] = useState("");
  const method = config.authMethod ?? "oauth-personal";
  const choice = !inConfig
    ? picked
    : method === "gemini-api-key"
      ? "key"
      : method === "oauth-personal"
        ? "account"
        : null;
  const option = options.find((item) => item.value === choice);
  const keyInConfig = inConfig && choice === "key";
  const keyInVariable = canSetVariable && choice === "key";
  const keyLabel = keyInConfig ? gt`Gemini API key` : envKey?.label;
  const keyValue = !keyInConfig ? apiKey : typeof config.apiKey === "string" ? config.apiKey : "";
  const [accepted, setAccepted] = useState(false);
  const pick = (next: SignInChoice) => {
    setAccepted(false);
    if (!inConfig) return setPicked(next);
    const { apiKey: _key, authMethod: _method, ...rest } = config;
    props.onConfig(next === "key" ? { ...rest, authMethod: "gemini-api-key" } : rest);
  };

  const store = keyInVariable ? null : signInStore(driver, { driver, config });
  const ids = new Set([
    ...providers.filter((item) => item.driver === driver).map((item) => item.instanceId as string),
    ...Object.keys(instances).filter(
      (id) => instances[id as ProviderInstanceId]?.driver === driver,
    ),
  ]);
  const collides =
    store !== null &&
    [...ids].some((id) => signInStore(driver, instances[id as ProviderInstanceId]) === store);
  const [suffix] = useState(() => randomUUID());
  const separate = separateSignInConfig(driver, suffix);
  const canSeparate =
    separate !== null &&
    !locks?.configKeys.has("setupMode") &&
    !Object.keys(separate).some((field) => locks?.configKeys.has(field));
  const [shared, setShared] = useState(false);

  const isolated =
    canSeparate && ((collides && !shared) || (keyInVariable && ids.size > 0 && !config.homePath));
  const needsConsent = collides && !isolated && choice !== "managed";
  const blocked =
    props.saving ||
    (needsConsent && !accepted) ||
    ((keyInVariable || keyInConfig) && !keyValue.trim());
  const save = () => {
    if (blocked) return;
    appUsage(props.environmentId).action("agent_setup_requested");
    if (choice === "managed") {
      props.onManagedCodex?.();
      return;
    }
    props.onSave({
      pacEnvironment: keyInVariable
        ? withEnvironmentKey({ driver }, envKey.env, apiKey).environment
        : undefined,
      pacConfig: isolated ? separate : undefined,
    });
  };
  const saveOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key !== "Enter" ||
      event.nativeEvent.isComposing ||
      event.repeat ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    save();
  };
  const expanded = advanced || !!props.error;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.saving) props.onClose();
      }}
    >
      <WizardPopup>
        <WizardHeader
          title={
            props.configuredId
              ? gt`Set up ${{ name }}`
              : ids.size > 0
                ? gt`Add a ${{ tool: name }} account`
                : gt`Add ${{ name }}`
          }
          description={
            props.configuredId
              ? created?.auth.status === "authenticated"
                ? null
                : gt`Added on ${{ computer: props.environmentLabel }}. You can finish sign-in now or return later.`
              : gt`Add this Agent to ${{ computer: props.environmentLabel }}. Installation and sign-in come next.`
          }
        />
        {props.configuredId ? (
          <PreferredSignInMethod value={option?.method ?? null}>
            <ProviderWizardAuthenticationStep
              environmentId={props.environmentId}
              environmentLabel={props.environmentLabel}
              instanceId={props.configuredId}
              onFinish={props.onClose}
            />
          </PreferredSignInMethod>
        ) : (
          <>
            <WizardPanel>
              <div className="flex flex-col gap-4 text-sm leading-5.5">
                {options.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <span className="font-medium">
                      <T>Sign in with</T>
                    </span>
                    <SignInOptions
                      label={gt`Sign in with`}
                      options={options}
                      value={choice}
                      disabled={props.saving}
                      onChange={pick}
                    />
                  </div>
                )}
                {(keyInVariable || keyInConfig) && (
                  <div className="flex flex-col gap-1.5">
                    <label className="font-medium" htmlFor="pac-agent-key">
                      {keyLabel}
                    </label>
                    <Input
                      id="pac-agent-key"
                      type="password"
                      autoComplete="off"
                      maxLength={4_096}
                      value={keyValue}
                      disabled={props.saving}
                      onChange={(event) => {
                        const { value } = event.target;
                        if (keyInConfig) props.onConfig({ ...config, apiKey: value });
                        else setApiKey(value);
                      }}
                      onKeyDown={saveOnEnter}
                    />
                    <p className="text-muted-foreground">
                      <T>Saved on this computer for this account only.</T>
                    </p>
                  </div>
                )}
                {choice !== "managed" && (
                  <>
                    <div className="flex flex-col gap-1.5">
                      <label className="font-medium" htmlFor="pac-agent-name">
                        <T>Account name</T>
                      </label>
                      <Input
                        id="pac-agent-name"
                        value={props.label}
                        placeholder={name}
                        disabled={props.saving}
                        onChange={(event) => props.onIdentity({ label: event.target.value })}
                        onKeyDown={saveOnEnter}
                      />
                      <p className="text-muted-foreground">
                        <T>This is the name shown when choosing a model in chat.</T>
                      </p>
                    </div>
                    {collides && (
                      <div className="flex flex-col gap-2 rounded-lg bg-muted/60 px-3 py-3 text-muted-foreground">
                        {!canSeparate ? (
                          <p>
                            {canSetVariable
                              ? gt`${{ name }} keeps one sign-in on this computer. To use another account, choose an API key.`
                              : gt`${{ name }} keeps one sign-in on this computer. This account uses the same one.`}
                          </p>
                        ) : (
                          <>
                            <p>
                              {shared
                                ? gt`This account uses the sign-in already on this computer. Signing out here signs out both.`
                                : driver === "claudeAgent"
                                  ? gt`This account signs in separately. Your global CLAUDE.md, skills and permission rules stay with the existing account.`
                                  : gt`This account signs in separately. Sessions, skills and settings are shared.`}
                            </p>
                            <label className="flex w-fit cursor-pointer items-center gap-2 text-foreground">
                              <input
                                className="size-4 shrink-0"
                                type="checkbox"
                                checked={shared}
                                disabled={props.saving}
                                onChange={(event) => {
                                  setShared(event.target.checked);
                                  setAccepted(false);
                                }}
                              />
                              <T>Use the existing sign-in instead</T>
                            </label>
                          </>
                        )}
                      </div>
                    )}
                    {needsConsent && (
                      <label className="flex cursor-pointer items-start gap-2 rounded-lg bg-muted/60 px-3 py-3">
                        <input
                          className="mt-1 size-4 shrink-0"
                          type="checkbox"
                          checked={accepted}
                          disabled={props.saving}
                          onChange={(event) => setAccepted(event.target.checked)}
                        />
                        <T>
                          I understand that sharing a sign-in directory can also change the account
                          used by other configurations.
                        </T>
                      </label>
                    )}
                    <div className="border-t border-foreground/10 pt-2">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus"
                        onClick={() => setAdvanced(!expanded)}
                      >
                        <T>Advanced configuration (optional)</T>
                        <ChevronDownIcon className={expanded ? "size-4 rotate-180" : "size-4"} />
                      </button>
                      {expanded && (
                        <div className="grid min-w-0 gap-3 pt-2" inert={props.saving}>
                          <label htmlFor="pac-instance-id" className="font-medium">
                            <T>Instance ID</T>
                          </label>
                          <Input
                            id="pac-instance-id"
                            value={props.instanceId}
                            aria-invalid={!!props.error}
                            aria-describedby="pac-instance-id-help"
                            spellCheck={false}
                            onChange={(event) =>
                              props.onIdentity({ instanceIdOverride: event.target.value })
                            }
                          />
                          <p
                            id="pac-instance-id-help"
                            role={props.error ? "alert" : undefined}
                            className={props.error ? "text-destructive" : "text-muted-foreground"}
                          >
                            {props.error ??
                              gt`Generated from the name. Change it only if another tool needs a specific ID.`}
                          </p>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <T>Accent color</T>
                            <ProviderAccentColorPicker
                              displayName={props.label || name}
                              value={props.accentColor || undefined}
                              onCommit={(accentColor) => props.onIdentity({ accentColor })}
                              layout="inline"
                            />
                          </div>
                          {props.hasFields && (
                            <ProviderSettingsForm
                              definition={props.definition}
                              value={isolated ? { ...config, ...separate } : config}
                              idPrefix={`add-provider-${props.driver}`}
                              variant="settings"
                              onChange={(value) => {
                                setAccepted(false);
                                // Editing another field must not turn the generated login
                                // directory into an explicit custom directory.
                                const key = driver === "codex" ? "shadowHomePath" : "homePath";
                                if (isolated && value && value[key] === separate[key]) {
                                  const rest = { ...value };
                                  delete rest[key];
                                  props.onConfig(rest);
                                } else {
                                  props.onConfig(value);
                                }
                              }}
                              managed={locks && { keys: locks.configKeys, reason: locks.reason }}
                              environmentId={props.environmentId}
                            />
                          )}
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </WizardPanel>
            <WizardFooter>
              <PillButton disabled={props.saving} onClick={props.onClose}>
                <T>Cancel</T>
              </PillButton>
              <PillButton disabled={blocked} tone="primary" onClick={save}>
                {props.saving ? gt`Adding…` : gt`Add and continue`}
              </PillButton>
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}

function SignInOptions(props: {
  readonly label: string;
  readonly options: readonly SignInOption[];
  readonly value: SignInChoice | null;
  readonly disabled: boolean;
  readonly onChange: (value: SignInChoice) => void;
}) {
  const id = useId();
  const tabStop = props.value ?? props.options[0]?.value;
  return (
    <div
      role="radiogroup"
      aria-label={props.label}
      onKeyDown={moveGroupFocus}
      className="flex flex-col gap-1"
    >
      {props.options.map((option) => {
        const active = option.value === props.value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={option.title}
            aria-describedby={`${id}-${option.value}`}
            tabIndex={option.value === tabStop ? 0 : -1}
            disabled={props.disabled}
            onClick={() => props.onChange(option.value)}
            className={cn(
              "flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-pac-focus disabled:opacity-50",
              active ? "border-foreground/40" : "border-foreground/10 hover:bg-foreground/[0.04]",
            )}
          >
            <span className="flex min-w-0 flex-col">
              <span className="font-medium text-foreground">{option.title}</span>
              <span
                id={`${id}-${option.value}`}
                className="text-pac-sm leading-5 text-muted-foreground"
              >
                {option.description}
              </span>
            </span>
            <span
              aria-hidden
              className={cn(
                "mt-1 flex size-3.5 shrink-0 items-center justify-center rounded-full border",
                active ? "border-foreground bg-foreground" : "border-foreground/30",
              )}
            >
              {active ? <span className="size-1.5 rounded-full bg-background" /> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
