import type { ServerProvider, ServerProviderUsageWindow } from "@t3tools/contracts";
import {
  exhaustedConnectionWindow,
  planUsageWindows,
  remainingPercent,
  windowLimitsModel,
} from "@t3tools/shared/usageLimits";
import { msg } from "gt-react";
import type { MessageResolver } from "~/i18n/messages";
import { isPacliProvider } from "../pacli.logic";
import { agentBrand } from "./agentTargets.logic";
import { harnessState } from "./data.logic";
import { compareDisplayNames } from "../messages";

export type AgentBilling = {
  readonly kind:
    | "subscription"
    | "api"
    | "gateway"
    | "unknown-route"
    | "per-model"
    | "pac"
    | "account"
    | "unknown";
  readonly label: string;
  readonly detail: string;
  readonly endpoint?: string;
  readonly service?: string;
};

export function maskedAgentEmail(email: string | undefined) {
  const value = email?.trim() ?? "";
  const at = value.lastIndexOf("@");
  if (at < 1 || at === value.length - 1) return "";
  return `${value.slice(0, Math.min(3, Math.max(1, at - 2)))}••${value.slice(at)}`;
}

// The CLI can stop sessions for a directory even if this connection overrides its login with a key.
export function usesDirectorySignIn(provider: ServerProvider) {
  return !(
    provider.driver === "claudeAgent" &&
    provider.auth.canLogout === false &&
    provider.setup?.canAuthenticate === false
  );
}

export function sharedLogins(provider: ServerProvider, providers: readonly ServerProvider[]) {
  if (!usesDirectorySignIn(provider)) return [];
  return providers.filter(
    (item) =>
      item.driver === provider.driver &&
      usesDirectorySignIn(item) &&
      item.enabled &&
      item.auth.status === "authenticated" &&
      provider.auth.credentialScope?.includes(item.instanceId),
  );
}

export function agentIdentity(provider: ServerProvider): string {
  if (provider.auth.status !== "authenticated") return "";
  const { email, workspaceId } = provider.auth;
  const workspace =
    workspaceId && workspaceId.length > 12 ? "…" + workspaceId.slice(-8) : workspaceId;
  return [maskedAgentEmail(email), workspace].filter(Boolean).join(" · ");
}

function endpointHost(origin: string | undefined) {
  if (!origin) return;
  try {
    const address = new URL(origin);
    if (address.protocol === "https:" || address.protocol === "http:") return address.host;
  } catch {
    // A malformed or older origin must not expose its path, credentials or query.
  }
  return;
}

export function modelService(provider: ServerProvider, slug: string) {
  const model = provider.models.find(
    (entry) => entry.slug === slug || entry.aliases?.includes(slug),
  );
  return model && reportedService(provider, model);
}

function reportedService(provider: ServerProvider, model: ServerProvider["models"][number]) {
  if (model.subProvider?.trim()) return model.subProvider.trim();
  // OpenCode sends a canonical providerID/modelID. Free-form custom IDs are not a route report.
  if (provider.driver === "opencode" && !model.isCustom) {
    return /^([a-z0-9_.-]+)\/.+$/i.exec(model.slug)?.[1];
  }
  return;
}

export function agentBilling(
  provider: ServerProvider,
  resolve: MessageResolver,
  model?: string,
): AgentBilling {
  const { auth, driver } = provider;
  const type = auth.type;
  const endpoint = endpointHost(auth.endpoint);
  if (auth.endpointUnknown || ((auth.endpoint || type === "customEndpoint") && !endpoint)) {
    return {
      kind: "unknown-route",
      label: resolve(msg("Check request destination")),
      detail: resolve(msg("Billing not confirmed")),
    };
  }
  if (endpoint) {
    return {
      kind: "gateway",
      label: resolve(msg("Custom gateway")),
      detail: endpoint,
      endpoint,
    };
  }
  if (isPacliProvider(provider)) {
    return {
      kind: "pac",
      label: resolve(msg("PAC account")),
      detail: resolve(msg("Shared PAC credit")),
    };
  }
  const service = model && modelService(provider, model);
  if (
    service ||
    driver === "opencode" ||
    provider.subProviders?.length ||
    provider.models.some((item) => item.subProvider)
  ) {
    // Only summarize providers actually attached to models in this catalog. A single
    // unrecognized custom slug cannot inherit a provider from the rest of the list.
    const services = new Set<string>();
    if (!model) {
      for (const item of provider.models) {
        const name = reportedService(provider, item);
        if (name) services.add(name);
      }
    }
    const names = [...services].slice(0, 2).join(" · ");
    return {
      kind: "per-model",
      label: service || resolve(msg("Varies by model")),
      detail: service
        ? resolve(msg("Check billing with this provider"))
        : model
          ? resolve(msg("Billing not confirmed"))
          : names
            ? names + (services.size > 2 ? ` +${services.size - 2}` : "")
            : resolve(msg("View model providers")),
      ...(service ? { service } : {}),
    };
  }
  if (auth.status === "unauthenticated") {
    return { kind: "unknown", label: resolve(msg("Not signed in")), detail: "" };
  }
  if (
    type &&
    [
      "apiKey",
      "api-key",
      "api_key",
      "gemini-api-key",
      "agent-platform",
      "amazonBedrock",
      "bedrock",
      "cloudProvider",
      "gcp",
      "console",
    ].includes(type)
  ) {
    return {
      kind: "api",
      label: resolve(msg("API billing")),
      detail:
        auth.label ??
        (driver === "codex"
          ? "OpenAI"
          : driver === "claudeAgent"
            ? "Anthropic"
            : agentBrand(provider)),
    };
  }
  if (auth.status !== "authenticated") {
    return { kind: "unknown", label: resolve(msg("Sign-in not verified")), detail: "" };
  }
  if (auth.subscriptionSharing) {
    return {
      kind: "account",
      label: resolve(msg("ChatGPT account")),
      detail: resolve(msg("Separate sign-in")),
    };
  }
  const plan = auth.label?.replace(/ Subscription$/i, "");
  if (
    auth.label?.endsWith(" Subscription") ||
    (driver === "claudeAgent" && type && ["max", "pro", "team", "enterprise"].includes(type))
  ) {
    return {
      kind: "subscription",
      label: resolve(msg("Subscription")),
      detail: plan ?? agentBrand(provider),
    };
  }
  if (type === "chatgpt")
    return { kind: "account", label: resolve(msg("ChatGPT account")), detail: plan ?? "" };
  if (driver === "antigravity" && (!type || type.startsWith("oauth-"))) {
    return {
      kind: "account",
      label: resolve(msg("Google account")),
      detail: plan === "Google account" ? "" : (plan ?? ""),
    };
  }
  return { kind: "account", label: plan || resolve(msg("Signed in")), detail: "" };
}

export function usageWindowName(window: ServerProviderUsageWindow, resolve: MessageResolver) {
  if (window.label === "Session" || window.label === "5-hour" || window.label === "5h") {
    if (window.windowDurationMins === 300 || window.id === "five_hour")
      return resolve(msg("5 hours"));
    if (window.label === "Session") return resolve(msg("Session"));
  }
  if (window.label === "Weekly") return resolve(msg("Weekly"));
  if (window.label === "Monthly") return resolve(msg("Monthly"));
  return window.label;
}

export function remainingLabel(window: ServerProviderUsageWindow) {
  const value = remainingPercent(window);
  return value === 0 && window.usedPercent < 100 ? "<1" : String(value);
}

export function validUsageWindows(provider: ServerProvider, now: number) {
  const limits = provider.usageLimits;
  if (
    !limits ||
    provider.auth.endpoint ||
    provider.auth.endpointUnknown ||
    provider.auth.type === "customEndpoint" ||
    limits.needsUsageAccess ||
    limits.unavailable ||
    provider.auth.status === "unauthenticated"
  )
    return [];
  return planUsageWindows(provider.driver, limits.windows).filter(
    (window) => !window.resetsAt || Date.parse(window.resetsAt) > now,
  );
}

export function representativeWindow(provider: ServerProvider, now: number, model?: string) {
  const windows = validUsageWindows(provider, now);
  const exhausted = exhaustedConnectionWindow(provider, now, model ?? null);
  if (exhausted && windows.includes(exhausted)) return exhausted;
  const matching = windows.filter(
    (window) =>
      windowLimitsModel(window, model ?? null) &&
      (!model || !window.modelIds?.length || window.modelIds.includes(model)) &&
      (!model ||
        !window.providerIds?.length ||
        window.providerIds.includes(model.split("/")[0] ?? "")),
  );
  const usable = matching.filter((window) => window.usedPercent < 100);
  return usable.find((entry) => entry.kind === "session") ?? usable[0] ?? matching[0];
}

export function agentTool(provider: ServerProvider) {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- Pacli is the product name.
  if (isPacliProvider(provider)) return provider.displayName?.trim() || "Pacli";
  if (provider.driver === "acpRegistry")
    return provider.displayName?.trim() || agentBrand(provider);
  return agentBrand(provider);
}

export function connectionName(provider: ServerProvider, billing: AgentBilling) {
  const name = provider.displayName?.trim();
  return name && name !== agentTool(provider) && name !== provider.driver ? name : billing.label;
}

// Probe messages can contain endpoints, filesystem paths and provider output. Show only
// known failure categories here, never raw diagnostics or instructions to change security settings.
export function agentCheckFailure(provider: ServerProvider, resolve: MessageResolver) {
  const message = provider.message ?? "";
  if (
    provider.driver === "opencode" &&
    (message.startsWith("Failed to load OpenCode provider inventory") ||
      message.startsWith("OpenCode could not load its model list"))
  )
    return resolve(msg("Could not refresh models."));
  return resolve(msg("Connection failed"));
}

export function agentProblem(provider: ServerProvider, now: number, model?: string) {
  const state = harnessState(provider);
  if (
    state !== "ready" &&
    !(state === "unknown" && provider.status === "ready" && !provider.setup?.canAuthenticate)
  )
    return state;
  if (
    provider.auth.endpointUnknown ||
    (provider.auth.type === "customEndpoint" && !provider.auth.endpoint) ||
    (provider.auth.endpoint && !endpointHost(provider.auth.endpoint))
  )
    return "route";
  if (provider.modelsRetained) return "stale";
  if (!provider.models.length) return "empty";
  if (exhaustedConnectionWindow(provider, now, model ?? null)) return "limit";
  return null;
}

export function groupAgents(
  providers: readonly ServerProvider[],
  now: number,
  primary?: string,
  selected?: string,
) {
  const groups = new Map<string, ServerProvider[]>();
  const disabled: ServerProvider[] = [];
  for (const provider of providers) {
    if (harnessState(provider) === "disabled") {
      disabled.push(provider);
      continue;
    }
    // Registry entries and Pacli are different tools even when they share a driver.
    const key =
      provider.driver === "acpRegistry" || isPacliProvider(provider)
        ? "id:" + provider.instanceId
        : provider.driver;
    const rows = groups.get(key);
    if (rows) rows.push(provider);
    else groups.set(key, [provider]);
  }
  const list = Array.from(groups, ([id, members]) => {
    const shown =
      members.find((item) => item.instanceId === selected) ??
      members.find((item) => item.instanceId === primary) ??
      members.find((item) => !agentProblem(item, now)) ??
      members[0]!;
    return { id, shown, members };
  });
  list.sort(
    (a, b) =>
      Number(b.members.some((p) => p.instanceId === primary)) -
        Number(a.members.some((p) => p.instanceId === primary)) ||
      compareDisplayNames(agentTool(a.shown), agentTool(b.shown)),
  );
  return { list, disabled };
}
