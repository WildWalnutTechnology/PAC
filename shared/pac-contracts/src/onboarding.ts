/**
 * 开机引导: the first-run guide's progress, kept on the computer itself so a second device that
 * connects to it does not run the guide again. Kept in its own file; re-exported from index.ts.
 */
export const ONBOARDING = {
  /** GET -> OnboardingState ; PUT OnboardingStateUpdate -> OnboardingState */
  state: "/pac/onboarding/state",
} as const;

/** The seven steps, in order. Required steps cannot be skipped; the others can, and be resumed. */
export const ONBOARDING_STEPS = [
  { id: "welcome", required: true },
  { id: "harness", required: true },
  { id: "migrate", required: false },
  { id: "models", required: false },
  { id: "local-control", required: true },
  { id: "devices", required: false },
  { id: "main-bot", required: true },
] as const;

export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number]["id"];
export type OnboardingStepOutcome = "done" | "skipped";

export const isOnboardingStepId = (value: unknown): value is OnboardingStepId =>
  ONBOARDING_STEPS.some((step) => step.id === value);

export const isRequiredOnboardingStep = (id: OnboardingStepId): boolean =>
  ONBOARDING_STEPS.some((step) => step.id === id && step.required);

/** What the guide chose for the main bot; kept until the bots service has created it. */
export interface OnboardingMainBot {
  name: string;
  /** Provider instance id, e.g. "claudeAgent". */
  harness?: string;
  model?: string;
  effort?: string;
  instructions?: string;
  /** Avatar spec (BotAvatar), when one was chosen. */
  avatar?: string;
  /** Set once `POST /pac/bots` created it. */
  botId?: string;
}

export interface OnboardingState {
  /** When the guide was finished on this computer; null until then (the `firstRun` flag). */
  firstRunCompletedAt: string | null;
  /** The user opened the desktop before configuring agents. Absent on older runtimes. */
  firstRunDeferredAt?: string | null;
  /** Where a guide that was put off resumes. */
  currentStep: OnboardingStepId;
  steps: Partial<Record<OnboardingStepId, { outcome: OnboardingStepOutcome; at: string }>>;
  mainBot: OnboardingMainBot | null;
  updatedAt: string | null;
}

export interface OnboardingStateUpdate {
  currentStep?: OnboardingStepId;
  /** null clears a step's outcome. A required step only takes "done". */
  steps?: Partial<Record<OnboardingStepId, OnboardingStepOutcome | null>>;
  mainBot?: OnboardingMainBot | null;
  /** true finishes the guide (needs every required step done); false opens it again. */
  firstRunCompleted?: boolean;
  /** Defer setup without completing any step, granting access or creating a bot. */
  deferSetup?: true;
}
