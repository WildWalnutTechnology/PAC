/** How an Agent account signs in, what it bills to, and which accounts share a sign-in. */
import type { ProviderInstanceConfig, ServerProvider, ServerSettings } from "@t3tools/contracts";

import { environmentKeyFor, hasEnvironmentKey } from "../harness/harnessSignIn.logic";
import { isPacliProvider } from "../pacli.logic";

type Instances = ServerSettings["providerInstances"] | undefined;
type Account = Pick<ServerProvider, "driver" | "instanceId" | "displayName" | "auth">;

export type AgentAccessKind =
  /** Spends a plan's quota. */
  | "subscription"
  /** Signed in with an account, billed as API usage. */
  | "console"
  /** A key saved for this account or in the CLI's own login. */
  | "key"
  /** Billed as API usage, but the server does not say whether by key or by account. */
  | "api"
  | "cloud"
  /** Requests go to a custom address, so the stored login does not say who bills them. */
  | "endpoint"
  | "router"
  /** Signed in, billing unknown. */
  | "account";

export interface AgentAccess {
  readonly kind: AgentAccessKind;
  /** The plan, platform or address, as the server names it. */
  readonly detail?: string;
}

const CLOUD_TYPES = new Set(["bedrock", "amazonBedrock", "gcp", "cloudProvider", "agent-platform"]);
const KEY_TYPES = new Set(["api-key", "api_key", "gemini-api-key"]);
/** What the server calls a Claude login that bills an Anthropic Console account. */
const CLAUDE_CONSOLE_LABEL = "Anthropic Console";

/** Null while the account is signed out or its sign-in is not known yet. */
export function agentAccess(
  provider: Account,
  instance: ProviderInstanceConfig | undefined,
): AgentAccess | null {
  const { driver, auth } = provider;
  const { type, label } = auth;
  if (type === "customEndpoint" || auth.endpoint)
    return { kind: "endpoint", ...(auth.endpoint && { detail: hostOf(auth.endpoint) }) };
  const key = environmentKeyFor(driver);
  if (key && hasEnvironmentKey(instance, key.env)) return { kind: "key" };
  // Muse has no sign-in signal; it names the plan once its CLI reported usage.
  if (driver === "muse" && label) return { kind: "subscription", detail: label };
  if (auth.status !== "authenticated") return null;
  // The login may not be what pays: requests could go to a custom address.
  if (auth.endpointUnknown) return { kind: "account" };
  if (isPacliProvider(provider)) return { kind: "router" };
  if (type && CLOUD_TYPES.has(type))
    return { kind: "cloud", ...(label && type !== "cloudProvider" && { detail: label }) };
  if (type && KEY_TYPES.has(type)) return { kind: "key" };
  if (type === "apiKey") {
    if (driver === "codex") return { kind: "key" };
    return { kind: label === CLAUDE_CONSOLE_LABEL ? "console" : "api" };
  }
  const plan = label?.replace(/ Subscription$/iu, "").trim();
  const subscription = { kind: "subscription", ...(plan && { detail: plan }) } as const;
  if (driver === "claudeAgent") return type ? subscription : { kind: "account" };
  if (driver === "codex")
    return type === "chatgpt" || auth.subscriptionSharing ? subscription : { kind: "account" };
  if (driver === "cursor") return { kind: type === "browser" ? "subscription" : "account" };
  if (driver === "antigravity") return subscription;
  if (driver === "fx" && label && / subscription$/iu.test(label)) return subscription;
  return { kind: "account" };
}

function hostOf(address: string): string {
  return URL.parse(address)?.host || address;
}

function configText(instance: ProviderInstanceConfig | undefined, key: string): string {
  const config = instance?.config;
  if (!config || typeof config !== "object") return "";
  const value = (config as Record<string, unknown>)[key];
  return typeof value === "string" ? value.trim() : "";
}

function variable(instance: ProviderInstanceConfig | undefined, ...names: string[]): string {
  for (const name of names) {
    const value = instance?.environment?.find((item) => item.name === name)?.value;
    if (typeof value === "string" && value.trim()) return `${name}=${value.trim()}`;
  }
  return "";
}

/** One spelling per directory; the CLI's usual one counts as unset. */
function loginDirectory(path: string, usual: string): string {
  const directory = path.replace(/^[A-Z_]+=/u, "").replace(/(?<=.)\/+$/u, "");
  return directory === usual ? "" : directory;
}

/** Where the CLI keeps its login, for CLIs whose login a variable can move. */
const HOME_VARIABLES: Record<string, readonly string[]> = {
  opencode: ["XDG_DATA_HOME", "HOME"],
  pi: ["PI_CODING_AGENT_DIR", "HOME"],
  fx: ["FX_HOME", "HOME"],
  kiro: ["HOME"],
  muse: ["HOME"],
};

/**
 * Names the stored login an instance uses; equal names mean one shared sign-in. Null when the
 * instance has its own: its own key, or a driver that stores one login per instance.
 * `continuation.groupKey` does not answer this: it says who can resume a session.
 */
export function signInStore(
  driver: string,
  instance: ProviderInstanceConfig | undefined,
): string | null {
  const key = environmentKeyFor(driver);
  if (key && hasEnvironmentKey(instance, key.env)) return null;
  if (driver === "claudeAgent") {
    const home = configText(instance, "homePath") || variable(instance, "CLAUDE_CONFIG_DIR");
    return `${driver}:${loginDirectory(home, "~/.claude")}`;
  }
  if (driver === "codex") {
    if (configText(instance, "setupMode") === "managed") return null;
    const home =
      configText(instance, "shadowHomePath") ||
      configText(instance, "homePath") ||
      variable(instance, "CODEX_HOME");
    return `${driver}:${loginDirectory(home, "~/.codex")}`;
  }
  if (driver === "acpRegistry") {
    const agent = configText(instance, "agentId");
    return agent ? `${driver}:${agent}` : null;
  }
  const names = HOME_VARIABLES[driver];
  return names ? `${driver}:${variable(instance, ...names)}` : null;
}

/** The other accounts that sign in and out together with this one. */
export function sharedSignIns<T extends Account>(
  provider: Account,
  providers: readonly T[],
  instances: Instances,
): T[] {
  // The server sees the resolved CLI home and any managed credential binding.
  // Compare settings only for accounts whose server did not supply a scope.
  const scope = provider.auth.credentialScope;
  const store = signInStore(provider.driver, instances?.[provider.instanceId]);
  return providers.filter((other) => {
    if (other.instanceId === provider.instanceId) return false;
    if (scope) return scope.includes(other.instanceId);
    if (other.auth.credentialScope) return other.auth.credentialScope.includes(provider.instanceId);
    return store !== null && signInStore(other.driver, instances?.[other.instanceId]) === store;
  });
}

/**
 * Settings that give a new account its own login, or null when the CLI keeps only one. The
 * directory must be new each time: removing an account leaves its login on disk, and a later
 * account can get the same instance id.
 */
export function separateSignInConfig(
  driver: string,
  directory: string,
): Record<string, string> | null {
  if (driver === "claudeAgent") return { homePath: `~/.claude-accounts/${directory}` };
  // The shadow home keeps only the login apart; sessions, skills and settings stay shared.
  if (driver === "codex") return { shadowHomePath: `~/.codex-accounts/${directory}` };
  return null;
}

function groupKey(provider: Account, instance: ProviderInstanceConfig | undefined): string {
  if (isPacliProvider(provider)) return "pacli";
  if (provider.driver === "acpRegistry")
    return `acp:${configText(instance, "agentId") || provider.instanceId}`;
  return provider.driver;
}

/** The account an Agent has without anyone adding one. */
export const isDefaultAccount = (provider: Pick<ServerProvider, "driver" | "instanceId">) =>
  (provider.instanceId as string) === provider.driver;

/** Accounts under their Agent, in the given order, with the computer's default account first. */
export function groupAgentAccounts<T extends Account>(
  providers: readonly T[],
  instances: Instances,
): { readonly key: string; readonly accounts: T[] }[] {
  const groups = new Map<string, T[]>();
  for (const provider of providers) {
    const key = groupKey(provider, instances?.[provider.instanceId]);
    const accounts = groups.get(key);
    if (!accounts) groups.set(key, [provider]);
    else if (isDefaultAccount(provider)) accounts.unshift(provider);
    else accounts.push(provider);
  }
  return Array.from(groups, ([key, accounts]) => ({ key, accounts }));
}

/** What an account's stored login looks like from outside; it changes when the login does. */
const loginSignature = ({ auth }: Pick<Account, "auth">) =>
  JSON.stringify([auth.status, auth.type, auth.label, auth.email]);

export type SeenLogins = ReadonlyMap<string, string>;

/**
 * Accounts to check again because another account on the same stored login has just signed in or
 * out: the server only checks the account it was asked about. `seen` is null on the first look,
 * when a change may have been missed: accounts that disagree are then all checked, once.
 */
export function outdatedSignIns<T extends Account & Pick<ServerProvider, "enabled">>(
  seen: SeenLogins | null,
  providers: readonly T[],
  instances: Instances,
): { readonly seen: SeenLogins; readonly outdated: T["instanceId"][] } {
  const next = new Map(providers.map((item) => [item.instanceId as string, loginSignature(item)]));
  const outdated = new Set<T["instanceId"]>();
  for (const provider of providers) {
    const now = next.get(provider.instanceId);
    if (!seen) {
      const disagrees = sharedSignIns(provider, providers, instances).some(
        (other) =>
          other.enabled && other.auth.status !== "unknown" && next.get(other.instanceId) !== now,
      );
      if (provider.enabled && provider.auth.status !== "unknown" && disagrees)
        outdated.add(provider.instanceId);
      continue;
    }
    const before = seen.get(provider.instanceId);
    if (before === undefined || before === now) continue;
    for (const other of sharedSignIns(provider, providers, instances)) {
      // One that changed in the same update was checked too.
      const changed = seen.get(other.instanceId) !== next.get(other.instanceId);
      if (other.enabled && !changed && next.get(other.instanceId) !== now)
        outdated.add(other.instanceId);
    }
  }
  return { seen: next, outdated: [...outdated] };
}
