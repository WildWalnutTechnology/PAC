import type { ProviderAuthMethod, ServerProvider } from "@t3tools/contracts";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { harnessState } from "../settings/data.logic";

type Method = Pick<ProviderAuthMethod, "id" | "name">;

// Keep the server's opaque method IDs. Localize only the choices advertised by our own drivers.
export function agentSignInMethods(
  driver: ServerProvider["driver"],
  methods: readonly Method[] | undefined,
  resolve: MessageResolver,
  picked: string | null = null,
) {
  const choices = (methods ?? []).map(({ id, name }) => {
    if (driver === "codex") {
      if (id === "chatgpt") return { id, name: resolve(msg("ChatGPT account")) };
      if (id === "apiKey" || id === "api-key") return { id, name: resolve(msg("OpenAI API key")) };
    }
    if (driver === "claudeAgent") {
      if (id === "claudeai") return { id, name: resolve(msg("Claude subscription")) };
      if (id === "console") return { id, name: resolve(msg("Anthropic Console (API billing)")) };
      if (id === "sso") return { id, name: resolve(msg("Organization SSO")) };
    }
    return { id, name };
  });
  const preferred = driver === "codex" ? "chatgpt" : driver === "claudeAgent" ? "claudeai" : null;
  // Older Codex servers spell the explicitly chosen API key method differently.
  const legacyKey = driver === "codex" && picked === "apiKey" ? "api-key" : null;
  // Without an explicit selection, only preselect a known account method.
  const initialId =
    (
      choices.find((choice) => choice.id === picked) ??
      choices.find((choice) => choice.id === legacyKey) ??
      choices.find((choice) => choice.id === preferred)
    )?.id ?? "";
  return { choices, initialId };
}

export function agentSetupNotice(provider: ServerProvider, name: string, resolve: MessageResolver) {
  switch (harnessState(provider)) {
    case "checking":
      return {
        label: resolve(msg`${{ name }} · Checking…`),
        description: resolve(msg("Checking installation and sign-in status.")),
        action: resolve(msg`Check ${{ name }}`),
      };
    case "signed-out":
      return {
        label: resolve(msg`${{ name }} · Not signed in`),
        description: resolve(msg("Sign in to use the models for this account.")),
        action: resolve(msg`Sign in to ${{ name }}`),
      };
    case "not-installed":
      return {
        label: resolve(msg`${{ name }} · Not installed`),
        description: resolve(msg`Install ${{ name }} on this computer to use its models.`),
        action: resolve(msg`Install ${{ name }}`),
      };
    default:
      return null;
  }
}
