/** The first-run guide's rules without React: step order, what may be skipped, where to resume. */
import {
  isRequiredOnboardingStep,
  type OnboardingState,
  type OnboardingStateUpdate,
  type OnboardingStepId,
  type OnboardingStepOutcome,
} from "@t3tools/pac-contracts";

// The computer picker is step 1. ACO also accepts step IDs from older clients.
export const configurationSteps = [
  "harness",
  "local-control",
  "devices",
] as const satisfies readonly OnboardingStepId[];
export type OnboardingConfiguration = (typeof configurationSteps)[number];
export const guideStepCount = 1 + configurationSteps.length;

/** The step the guide shows for a saved or requested one. */
export function guideStep(id: OnboardingStepId): OnboardingConfiguration {
  if (id === "welcome") return "harness";
  if (id === "migrate" || id === "models") return "local-control";
  return configurationSteps.find((step) => step === id) ?? "devices";
}

export const canSkipOnboardingStep = (id: OnboardingConfiguration): boolean =>
  !isRequiredOnboardingStep(id);

/** What a step's own conditions say about leaving it forward. */
export interface OnboardingStepGate {
  /** Harness: how many agents are ready to start sessions. */
  readonly harnessReady?: number;
}

export function canFinishOnboardingStep(
  id: OnboardingConfiguration,
  gate: OnboardingStepGate,
): boolean {
  if (id === "harness") return (gate.harnessReady ?? 0) >= 1;
  return true;
}

/**
 * Older runtimes require a welcome outcome even though the welcome screen is now part of the
 * picker, and a main-bot outcome before the guide may finish. The last step records both.
 */
export function finishOnboardingStep(
  id: OnboardingConfiguration,
  outcome: OnboardingStepOutcome,
  steps: OnboardingState["steps"],
): OnboardingStateUpdate & { currentStep: OnboardingConfiguration } {
  if (outcome === "skipped" && !canSkipOnboardingStep(id)) {
    throw new Error(`Onboarding step ${id} cannot be skipped.`);
  }
  const needsHarness = id !== "harness" && steps.harness?.outcome !== "done";
  const next = configurationSteps[configurationSteps.indexOf(id) + 1];
  const finishes = next === undefined && !needsHarness;
  const outcomes: Record<string, OnboardingStepOutcome> = {
    ...(steps.welcome?.outcome === "done" ? {} : { welcome: "done" }),
    [id]: outcome,
    ...(finishes ? { "main-bot": "done" } : {}),
  };
  return {
    steps: outcomes as NonNullable<OnboardingStateUpdate["steps"]>,
    currentStep: needsHarness ? "harness" : (next ?? id),
    ...(finishes ? { firstRunCompleted: true } : {}),
  };
}

/**
 * Whether the upstream first-run Welcome (agents + session import for the local server) may open.
 * PAC uses its own guide for the chosen cloud computer, even on a fresh local server.
 */
export const upstreamWelcomeEnabled = (input: {
  readonly authenticated: boolean;
  readonly pacProduct: boolean;
}): boolean => input.authenticated && !input.pacProduct;

/**
 * What the App window shows for the chosen cloud computer. The App opens only once the computer
 * is connected and its guide is finished, as it says or as this device saw before; otherwise the
 * window stays on a screen that says why. There is no way to put the guide off.
 */
export type OnboardingGateView =
  | "app"
  | "guide"
  /** Not connected yet, or connected and asked. */
  | "connecting"
  | "unreachable"
  /** Its runtime has no guide: an older runtime that is still updating. */
  | "outdated"
  | "failed";

/** Only a verified saved iPhone workspace can mount offline behind the connection dialog. */
export function companionView(
  status: "online" | "connecting" | "offline",
  wasOpen: boolean,
  restore: "covered" | "cached" | null = null,
) {
  if (wasOpen || status === "online" || restore === "covered") return "app";
  if (restore === "cached" && status === "connecting") return "app";
  return status === "offline" ? "unreachable" : "connecting";
}

export function onboardingGateView(input: {
  readonly computer: { readonly status: string };
  /** The computer's guide state as loaded: null without a connection yet. */
  readonly entry:
    | { readonly status: "loading" | "missing" | "error" }
    | {
        readonly status: "ready";
        readonly state: Pick<OnboardingState, "firstRunCompletedAt" | "firstRunDeferredAt">;
      }
    | null;
  /** Opened on purpose (`/pac/onboarding`) from inside the App. */
  readonly opened: boolean;
  /** This device saw the guide finished on this computer before. */
  readonly knownDone: boolean;
  /** Explicit choice on this device for an older computer without deferSetup. */
  readonly locallyDeferred?: boolean;
  /** The App was open on this computer earlier in this run: a lost connection does not close it. */
  readonly wasOpen: boolean;
}): OnboardingGateView {
  const { computer, entry } = input;
  const through = input.opened ? "guide" : "app";
  if (entry?.status === "ready") {
    const deferred =
      entry.state.firstRunDeferredAt === undefined
        ? input.locallyDeferred
        : Boolean(entry.state.firstRunDeferredAt);
    return entry.state.firstRunCompletedAt === null && !deferred ? "guide" : through;
  }
  // A returning workspace can show cached content while its connection starts.
  if (input.knownDone && (!input.opened || input.wasOpen || computer.status === "online")) {
    return through;
  }
  if (entry?.status === "missing") return "outdated";
  if (entry?.status === "error") return "failed";
  return computer.status === "offline" ? "unreachable" : "connecting";
}
