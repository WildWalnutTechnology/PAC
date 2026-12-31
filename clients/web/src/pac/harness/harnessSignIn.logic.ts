/** Which sign-in the App offers for a Harness CLI on a computer, without React. */
import type { ProviderInstanceConfig, ServerProvider } from "@t3tools/contracts";
import { harnessCliFor, type PacCliEnvKey, type PacHarnessCli } from "@t3tools/pac-contracts";

export type HarnessSignInMethod = "device" | "paste" | "terminal" | "app" | "none";

/**
 * Whether ProviderSetupSection handles this provider's install and sign-in. Antigravity
 * always uses it (for both `agy` on PATH and its managed runtime), and any provider the server
 * reports it can install (Claude Code and Codex with default binary paths) uses it too.
 */
export function usesProviderSetupSection(
  provider: Pick<ServerProvider, "driver" | "setup">,
): boolean {
  return provider.driver === "antigravity" || provider.setup?.canInstall === true;
}

/**
 * Built-in sign-in wins where the provider has one (Codex via ChatGPT, Claude, Cursor, Antigravity,
 * ACP agents); otherwise the CLI's login as PAC_HARNESS_CLIS describes it.
 */
export function signInMethod(
  provider: Pick<ServerProvider, "driver" | "setup">,
): HarnessSignInMethod {
  if (provider.setup?.canAuthenticate === true) return "app";
  const cli = harnessCliFor(provider.driver);
  if (!cli) return "none";
  // A provider whose built-in sign-in is off (Cursor with an API key) has nothing left to sign in to.
  return cli.login.kind === "app" ? "none" : cli.login.kind;
}

/** The command line typed into a terminal on the computer to sign in. */
export const loginCommand = (cli: PacHarnessCli): string => [cli.bin, ...cli.login.args].join(" ");

/**
 * The provider instance with `name` set to a sensitive value, the way the server stores provider keys
 * (the server moves sensitive values into its secret store). Other variables are kept as they are.
 */
export function withEnvironmentKey(
  instance: ProviderInstanceConfig,
  name: string,
  value: string,
): ProviderInstanceConfig {
  const others = (instance.environment ?? []).filter((variable) => variable.name !== name);
  return { ...instance, environment: [...others, { name, value: value.trim(), sensitive: true }] };
}

/** The API key variable this driver's CLI reads, or null when it takes no key that way. */
export function environmentKeyFor(driver: string): PacCliEnvKey | null {
  return harnessCliFor(driver)?.apiKey ?? null;
}

/** Whether the instance has its own value for `name`; the server sends a saved one redacted. */
export function hasEnvironmentKey(
  instance: ProviderInstanceConfig | undefined,
  name: string,
): boolean {
  return (instance?.environment ?? []).some(
    (variable) =>
      variable.name === name &&
      (variable.valueRedacted === true ||
        typeof variable.value !== "string" ||
        variable.value.trim().length > 0),
  );
}

export function withoutEnvironmentKey(
  instance: ProviderInstanceConfig,
  name: string,
): ProviderInstanceConfig {
  return {
    ...instance,
    environment: (instance.environment ?? []).filter((variable) => variable.name !== name),
  };
}
